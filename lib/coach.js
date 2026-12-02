// The Coach's answers (plan §7, #13, #14). Owner: Michael.
//
// When it runs: ONLY inside POST /field/api/sync, after the entries are saved,
// with a 15-second cap for the whole call. There's no background job. A
// question that isn't answered in time, or while the Anthropic API is down,
// stays unanswered (answer_text NULL) and is tried again on the agent's next
// sync. The AI is Claude through the Anthropic API, inference in the US
// (lib/ai.js).
// Meanwhile the phone already shows the matching playbook cards offline.
//
// What reaches the AI (plan §7 never-send list):
//   sent:  the question after lib/scrub.js, the text of the 3 best-matching
//          cards, and optionally the business's latest revenue, COGS and hours
//   never: business name, people's names, phone numbers, photos, GPS
// buildPrompt() is the ONLY place a prompt is assembled, and it's a pure
// function, so test/coach.test.js checks exactly what would be sent.
const fs = require('fs');
const path = require('path');
const { pool, query } = require('../db/pool');
const { createAi, AiUnavailableError } = require('./ai');
const { scrub } = require('./scrub');
// The SAME matcher the phone uses offline (Node 22 can require an ES module).
const { matchCards, splitDraft } = require('../public/field/js/coach-match.js');

const BUDGET_MS = 15_000;          // plan §7: total cap per sync request
const MIN_CALL_MS = 1_000;         // don't start a call with less time than this left
const MAX_PER_SYNC = 10;           // oldest first; the rest wait for the next sync
const SYSTEM_TEMPLATE = fs.readFileSync(path.join(__dirname, 'prompts', 'coach.txt'), 'utf8');
const LANGUAGE = { en: 'English', pis: 'Solomon Islands Pijin' };
// Saved when the model declines a question (a refusal). Retrying would get the
// same result every sync, so this closes the question instead. English only:
// a Pijin version needs SRCA review like the card drafts.
const DECLINED_ANSWER = 'The Coach can\'t answer this question. Please talk to your SRCA supervisor about it.\nNext step: raise it at your next check-in with your supervisor.';

// Cards in the shape bootstrap sends the phone, so coach-match.js works the
// same on both sides.
async function loadCards(db = { query }) {
  const { rows } = await db.query(
    `SELECT c.card_id, c.card_code, c.topic, c.sort_order, c.is_active,
            COALESCE(json_object_agg(t.lang, json_build_object(
              'title', t.title, 'problem_signs', t.problem_signs,
              'what_to_say', t.what_to_say, 'exercise', t.exercise))
              FILTER (WHERE t.lang IS NOT NULL), '{}') AS texts
       FROM playbook_card c LEFT JOIN playbook_card_text t ON t.card_id = c.card_id
      WHERE c.is_active
      GROUP BY c.card_id
      ORDER BY c.sort_order, c.card_id`
  );
  return rows;
}

// Pure: the system + user prompt for one question. Takes only what's allowed
// to be sent; the caller has already scrubbed the question.
function buildPrompt({ question, lang, cards, numbers }) {
  const language = LANGUAGE[lang] || LANGUAGE.en;
  const system = SYSTEM_TEMPLATE.replace('{{LANGUAGE}}', language);
  const cardText = cards.length
    ? cards.map((c) => {
      // English is the reviewed text; a Pijin draft is only used when a card
      // has no English (the model writes the Pijin answer itself).
      const t = c.texts.en || c.texts.pis;
      return [
        `Card: ${splitDraft(t.title).title}`,
        `Signs of the problem: ${t.problem_signs}`,
        `What to say: ${t.what_to_say}`,
        `Exercise: ${t.exercise}`,
      ].join('\n');
    }).join('\n\n')
    : '(No playbook card matched this question.)';
  const numberText = numbers
    ? [
      `Business numbers for ${numbers.reporting_month} (SBD):`,
      `- Revenue: ${numbers.revenue_sbd ?? 'not recorded'}`,
      `- Cost of goods: ${numbers.cogs_sbd ?? 'not recorded'}`,
      `- Hours worked: ${numbers.hours_worked ?? 'not recorded'}`,
    ].join('\n')
    : 'No business numbers were given.';
  const prompt = [
    `Question from the field agent (answer in ${language}):`,
    question,
    '',
    'Playbook cards:',
    cardText,
    '',
    numberText,
  ].join('\n');
  return { system, prompt };
}

// Latest numbers for the business the question is about (not rejected), as
// plain numbers only: no name, no place.
async function latestNumbers(db, businessId) {
  if (!businessId) return null;
  const { rows: [m] } = await db.query(
    `SELECT to_char(bm.reporting_month, 'YYYY-MM') AS reporting_month, bm.revenue_sbd::float AS revenue_sbd,
            bm.cogs_sbd::float AS cogs_sbd, bm.hours_worked::float AS hours_worked
       FROM business_metric bm JOIN field_entry fe ON fe.entry_id = bm.entry_id
      WHERE fe.business_id = $1 AND fe.review_status <> 'rejected'
      ORDER BY bm.reporting_month DESC, fe.recorded_at DESC LIMIT 1`,
    [businessId]
  );
  return m || null;
}

// What to scrub for this agent: the people they recorded consent for (and
// guardians), and every business name.
async function scrubLists(db, userId) {
  const { rows: people } = await db.query(
    `SELECT person_name, guardian_name FROM consent_record WHERE recorded_by = $1`, [userId]);
  const { rows: biz } = await db.query(`SELECT name FROM business`);
  return {
    names: people.flatMap((p) => [p.person_name, p.guardian_name]).filter(Boolean),
    businesses: biz.map((b) => b.name),
  };
}

// Rejects with a timeout error if `promise` takes longer than `ms`.
function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new AiUnavailableError(`Coach answer passed the ${ms} ms cap`, null, { timedOut: true })), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// Answer this agent's unanswered questions, oldest first, within the budget.
// Returns { answered: [{ question_id, answer_text, answered_at, card_ids }],
//           pending: <number still unanswered>, stopped: null | 'unavailable' | 'time' }
//
// makeAi(timeoutMs) builds the AI client for one call; tests inject a stub.
// The default passes the time left to the Anthropic driver, so a slow call is
// aborted (and logged as a timeout) instead of running on after the cap.
async function answerQuestions({ userId, budgetMs = BUDGET_MS, makeAi = (timeoutMs) => createAi({ timeoutMs }) } = {}) {
  const deadline = Date.now() + budgetMs;
  const { rows: questions } = await query(
    `SELECT question_id, lang, question_text, business_id FROM coach_question
      WHERE asked_by = $1 AND answer_text IS NULL
      ORDER BY asked_at, question_id
      LIMIT ${MAX_PER_SYNC}`,
    [userId]
  );
  const result = { answered: [], pending: questions.length, stopped: null };
  if (!questions.length) return result;

  const cards = await loadCards();
  const lists = await scrubLists({ query }, userId);

  for (const q of questions) {
    const remaining = deadline - Date.now();
    if (remaining < MIN_CALL_MS) { result.stopped = 'time'; break; }

    const clean = scrub(q.question_text, lists);
    const used = matchCards(clean, cards, { lang: q.lang, n: 3 });
    const { system, prompt } = buildPrompt({
      question: clean, lang: q.lang, cards: used, numbers: await latestNumbers({ query }, q.business_id),
    });

    let out;
    try {
      // maxTokens is a ceiling, not a target: the model thinks before it
      // answers and thinking counts toward it. The prompt keeps it short.
      out = await withTimeout(makeAi(remaining).complete({ feature: 'coach_answer', system, prompt, maxTokens: 4000 }), remaining);
    } catch (err) {
      // By name too: if ai.js is ever loaded twice (vitest does this when a
      // test imports it as ESM), instanceof alone would miss the error.
      if (!(err instanceof AiUnavailableError || err?.name === 'AiUnavailableError')) throw err;
      if (err.refused) {
        // Declined: close it with a fixed "ask your supervisor" answer and
        // carry on with the next question.
        const saved = await saveAnswer(q.question_id, DECLINED_ANSWER, []);
        if (saved) { result.answered.push(saved); result.pending -= 1; }
        continue;
      }
      // API down, rate limited, bad key or too slow: stop here. Every later question
      // would fail the same way, and the agent is waiting on this response.
      // Nothing is saved, so all of them are retried on the next sync.
      result.stopped = err.timedOut ? 'time' : 'unavailable';
      break;
    }

    const saved = await saveAnswer(q.question_id, out.text, used.map((c) => c.card_id));
    if (saved) {
      result.answered.push(saved);
      result.pending -= 1;
    }
  }
  return result;
}

// One transaction: the answer and which cards it used. "answer_text IS NULL"
// makes two overlapping syncs harmless: the second save changes nothing.
async function saveAnswer(questionId, text, cardIds) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [row] } = await client.query(
      `UPDATE coach_question SET answer_text = $2, answered_at = now()
        WHERE question_id = $1 AND answer_text IS NULL
        RETURNING question_id, answer_text, answered_at`,
      [questionId, text]
    );
    if (!row) { await client.query('ROLLBACK'); return null; }
    for (const id of cardIds) {
      await client.query(`INSERT INTO coach_question_card (question_id, card_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [questionId, id]);
    }
    await client.query('COMMIT');
    return { ...row, card_ids: cardIds };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { answerQuestions, buildPrompt, loadCards, BUDGET_MS, DECLINED_ANSWER };
