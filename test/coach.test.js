// Coach (plan §7, §8, Phase 5): scrub, card matching, the playbook seed,
// answering inside /field/api/sync with the fake AI driver, the AI being
// down (unanswered, retried next sync), the 15 s cap, the never-send list,
// and the helpful / seen feedback from the phone.
//
// The Anthropic API is never called: AI_DRIVER=fake in vitest, and the failure
// and slow cases use AI_FAKE_FAIL or an injected stub.
import fs from 'fs';
import crypto from 'crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb } from './helpers/db.js';
import app from '../app.js';
import poolModule from '../db/pool.js';
import scrubModule from '../lib/scrub.js';
import coach from '../lib/coach.js';
import ai from '../lib/ai.js';
import { matchCards, searchCards, splitDraft, tokens, DRAFT_MARKER } from '../public/field/js/coach-match.js';
import { toWireEntryWithHash, toWireConsent } from '../public/field/js/payload.js';

const { pool, query } = poolModule;
const { scrub } = scrubModule;
const { answerQuestions, buildPrompt, BUDGET_MS, DECLINED_ANSWER } = coach;
const { createAi, AiUnavailableError } = ai;
const PASSWORD = process.env.FIELD_STUB_PASSWORD;
const FAKE_ANSWER = 'Fake coach answer based on the matching playbook cards. Next step: write down today\'s sales.';
const uuid = () => crypto.randomUUID();

// Cards in the shape bootstrap sends (and the phone stores).
const card = (card_id, topic, en, pis, o = {}) => ({
  card_id, topic, sort_order: card_id, is_active: true,
  texts: {
    en: en && { title: en[0], problem_signs: en[1], what_to_say: en[2], exercise: en[3] },
    ...(pis ? { pis: { title: `${pis[0]} (${DRAFT_MARKER})`, problem_signs: pis[1], what_to_say: pis[2], exercise: pis[3] } } : {}),
  },
  ...o,
});
const CARDS = [
  card(1, 'pricing', ['Price that covers every cost', 'Sells a lot but no money is left.', 'Add up every cost of one item.', 'List the costs of one batch.'],
    ['Praes wea kavarem evri kost', 'Hem selem plande bat no eni mani stap.', 'Ademap evri kost.', 'Raetem evri kost.']),
  card(2, 'cash_flow', ['Keep business and family money apart', 'The cash box pays school fees.', 'Keep business money in its own tin.', 'Use two tins for a week.'],
    ['Seperetim mani blong bisnis an famili', 'Mani boks hem pem skul fi.', 'Putum mani blong bisnis seleva.', 'Iusim tufala tin.']),
  card(3, 'stock', ['Buying the right amount', 'Bread goes stale and is thrown away.', 'Use past sales to decide how much to buy.', 'Look at two weeks of sales.'], null),
  card(4, 'stock', ['Old retired card about flour', 'Flour flour flour.', 'Flour.', 'Flour.'], null, { is_active: false }),
];

// ===========================================================================
// scrub (pure)
// ===========================================================================
describe('scrub: never-send list', () => {
  const lists = {
    names: ['Mere Tausinga', 'John Kiriau', 'Rose Ramofafia', "Ta'ake Sope", 'Ellen Maebiru'],
    businesses: ['Honiara Bakery', 'Auki Sewing Group'],
  };

  it('removes recorded names, whole or in part, in any case', () => {
    expect(scrub('Mere Tausinga wants to raise her bread price', lists)).toBe('[name] wants to raise her bread price');
    expect(scrub('john kiriau and Rose sell at the market', lists)).toBe('[name] and [name] sell at the market');
    expect(scrub('Ramofafia keeps the cash box', lists)).toBe('[name] keeps the cash box');
    expect(scrub("Ta'ake asked about savings", lists)).toBe('[name] asked about savings');
    // A guardian's name is on the list the same way (lib/coach.js adds both).
    expect(scrub('Maebiru is her guardian', lists)).toBe('[name] is her guardian');
  });

  it('does not touch a name inside a longer word, or ordinary words', () => {
    expect(scrub('Meremere buys flour', lists)).toBe('Meremere buys flour');
    expect(scrub('Johnson sells rice', lists)).toBe('Johnson sells rice');
    expect(scrub('How should I price bread for the market?', lists)).toBe('How should I price bread for the market?');
  });

  it('removes business names only as a whole name, so place words still match cards', () => {
    expect(scrub('Honiara Bakery sells 200 loaves a day', lists)).toBe('[business] sells 200 loaves a day');
    expect(scrub('bakeries in Honiara pay more for flour', lists)).toBe('bakeries in Honiara pay more for flour');
    expect(scrub('auki sewing group needs fabric', lists)).toBe('[business] needs fabric');
  });

  it('removes Solomon Islands phone numbers in the ways people write them', () => {
    for (const phone of ['+677 749 1234', '+6777491234', '677 7491234', '749 1234', '749-1234', '7491234', '+677 22 123']) {
      expect(scrub(`Call her on ${phone} please`, lists), phone).toBe('Call her on [phone] please');
    }
    expect(scrub('Account 0012345678901 at the bank', lists)).toBe('Account [phone] at the bank');
  });

  it('removes emails', () => {
    expect(scrub('Email mere.t@gmail.com or info@shop.com.sb', lists)).toBe('Email [email] or [email]');
  });

  it('keeps ordinary money amounts, dates and counts', () => {
    const text = 'We sold $1,500 last week, SBD 2000 in October, 12 loaves on 2026-11-20 at 7.50 each';
    expect(scrub(text, lists)).toBe(text);
  });

  it('works with nothing to scrub and with empty input', () => {
    expect(scrub('How do I save money?')).toBe('How do I save money?');
    expect(scrub('')).toBe('');
    expect(scrub(null)).toBe('');
  });
});

// ===========================================================================
// matching (pure, shared with the phone)
// ===========================================================================
describe('coach-match: keyword matching shared by phone and server', () => {
  it('finds the right card for an English question, top 3 at most, never an inactive card', () => {
    expect(matchCards('How do I set the price for my bread? My costs went up', CARDS).map((c) => c.card_id)[0]).toBe(1);
    expect(matchCards('Family keeps taking money from the cash box for school fees', CARDS).map((c) => c.card_id)[0]).toBe(2);
    expect(matchCards('bread stale flour stock price money', CARDS).length).toBeLessThanOrEqual(3);
    expect(matchCards('flour flour', CARDS).map((c) => c.card_id)).not.toContain(4);
  });

  it('finds cards for a Pijin question, including an English-only card', () => {
    expect(matchCards('Hao nao mi save setem praes?', CARDS, { lang: 'pis' }).map((c) => c.card_id)[0]).toBe(1);
    expect(matchCards('Famili tekem mani from mani boks', CARDS, { lang: 'pis' }).map((c) => c.card_id)[0]).toBe(2);
    expect(matchCards('stale bread', CARDS, { lang: 'pis' }).map((c) => c.card_id)).toContain(3);
  });

  it('returns nothing when no word overlaps', () => {
    expect(matchCards('What is the weather tomorrow?', CARDS)).toEqual([]);
    expect(matchCards('', CARDS)).toEqual([]);
  });

  it('search narrows by every word typed, and prefixes count', () => {
    expect(searchCards('', CARDS).map((c) => c.card_id)).toEqual([1, 2, 3]);
    expect(searchCards('tins', CARDS).map((c) => c.card_id)).toEqual([2]);
    expect(searchCards('pri', CARDS).map((c) => c.card_id)).toEqual([1]);
    expect(searchCards('bread stale', CARDS).map((c) => c.card_id)).toEqual([3]);
    expect(searchCards('praes', CARDS).map((c) => c.card_id)).toEqual([1]);
  });

  it('splitDraft finds the draft marker and gives the clean title', () => {
    expect(splitDraft(`Setem praes (${DRAFT_MARKER})`)).toEqual({ title: 'Setem praes', isDraft: true });
    expect(splitDraft('Price that covers every cost (SBD)')).toEqual({ title: 'Price that covers every cost (SBD)', isDraft: false });
    expect(tokens('Prices and SALES')).toEqual(new Set(['price', 'sale']));
  });
});

// ===========================================================================
// the prompt (pure)
// ===========================================================================
describe('buildPrompt', () => {
  it('asks for under 120 words, card titles, one "Next step:", in the question language', () => {
    const { system, prompt } = buildPrompt({ question: 'How do I price bread?', lang: 'pis', cards: [CARDS[0]], numbers: null });
    expect(system).toContain('under 120 words');
    expect(system).toContain('Next step:');
    expect(system).toContain('Answer in Solomon Islands Pijin');
    expect(system).not.toContain('{{LANGUAGE}}');
    expect(prompt).toContain('Card: Price that covers every cost');
    expect(prompt).not.toContain(DRAFT_MARKER);
    expect(prompt).toContain('No business numbers were given.');
  });

  it('includes business numbers when given, and says so when no card matched', () => {
    const { prompt } = buildPrompt({ question: 'q', lang: 'en', cards: [],
      numbers: { reporting_month: '2026-10', revenue_sbd: 4200, cogs_sbd: 2100, hours_worked: null } });
    expect(prompt).toContain('(No playbook card matched this question.)');
    expect(prompt).toContain('Business numbers for 2026-10 (SBD):');
    expect(prompt).toContain('- Revenue: 4200');
    expect(prompt).toContain('- Hours worked: not recorded');
  });
});

// ===========================================================================
// database: seed file, answering in /sync, failure, cap, privacy, feedback
// ===========================================================================
describeDb('Coach answers through /field/api/sync', () => {
  const EMAIL = 'coach-agent@example.org';
  let agent, agentId, projectId, bizId;
  const cardIds = [];

  const signIn = async (email) => {
    const deviceId = uuid();
    const res = await request(app).post('/field/api/login').send({ email, password: PASSWORD, code: '000000', device_id: deviceId });
    expect(res.status).toBe(200);
    return { token: res.body.token, deviceId };
  };
  const sync = (body, who = agent) => request(app).post('/field/api/sync').set('Authorization', `Bearer ${who.token}`)
    .send({ device_id: who.deviceId, ...body });
  const question = (o = {}) => ({
    question_id: uuid(), question_text: 'How do I set a price for bread when my costs go up?', lang: 'en',
    business_id: null, asked_at: new Date().toISOString(), ...o,
  });
  const qRow = async (id) => (await query(
    `SELECT answer_text, answered_at, helpful, seen_at,
            ARRAY(SELECT card_id FROM coach_question_card WHERE question_id = $1 ORDER BY card_id) AS card_ids
       FROM coach_question WHERE question_id = $1`, [id])).rows[0];
  const logCount = async (status) => (await query(
    `SELECT COUNT(*)::int AS n FROM ai_call_log WHERE feature = 'coach_answer' AND status = $1`, [status])).rows[0].n;
  // Every earlier question of this agent answered, so each test starts clean.
  const settle = () => query(`UPDATE coach_question SET answer_text = 'settled', answered_at = now() WHERE asked_by = $1 AND answer_text IS NULL`, [agentId]);

  beforeAll(async () => {
    await query(`INSERT INTO app_user (email, full_name, role) VALUES ($1, 'Coach Agent', 'field') ON CONFLICT (email) DO NOTHING`, [EMAIL]);
    agentId = (await query(`SELECT user_id FROM app_user WHERE email = $1`, [EMAIL])).rows[0].user_id;
    agent = await signIn(EMAIL);

    // Own place, removed in afterAll (other test files count places).
    projectId = (await query(
      `INSERT INTO project (pillar_id, name, slug, latitude, longitude, status)
       VALUES ((SELECT pillar_id FROM pillar WHERE slug = 'job-creation'), 'Test Coach Village', 'test-coach-village', -9.4319, 159.9556, 'active')
       RETURNING project_id`)).rows[0].project_id;
    bizId = (await query(
      `INSERT INTO business (project_id, pillar_id, name, slug, latitude, longitude, status)
       VALUES ($1, (SELECT pillar_id FROM pillar WHERE slug = 'job-creation'), 'Tausinga Family Bakery', 'test-coach-bakery', -9.4319, 159.9556, 'active')
       RETURNING business_id`, [projectId])).rows[0].business_id;

    // Three test cards (removed in afterAll: field-auth.test expects only T-PRICE).
    for (const c of CARDS.slice(0, 3)) {
      const { rows: [r] } = await query(
        `INSERT INTO playbook_card (card_code, topic, sort_order) VALUES ($1, $2, $3) RETURNING card_id`,
        [`TC-${c.card_id}`, c.topic, 100 + c.card_id]);
      cardIds.push(r.card_id);
      for (const [lang, t] of Object.entries(c.texts)) {
        if (!t) continue;
        await query(`INSERT INTO playbook_card_text (card_id, lang, title, problem_signs, what_to_say, exercise) VALUES ($1,$2,$3,$4,$5,$6)`,
          [r.card_id, lang, t.title, t.problem_signs, t.what_to_say, t.exercise]);
      }
    }
  });

  afterAll(async () => {
    delete process.env.AI_FAKE_FAIL;
    await query(`DELETE FROM coach_question_card WHERE question_id IN (SELECT question_id FROM coach_question WHERE asked_by = $1) OR card_id = ANY($2)`, [agentId, cardIds]);
    await query(`DELETE FROM coach_question WHERE asked_by = $1`, [agentId]);
    await query(`DELETE FROM playbook_card WHERE card_id = ANY($1)`, [cardIds]);
    const placeEntries = `SELECT e.entry_id FROM field_entry e LEFT JOIN business b ON b.business_id = e.business_id
                           WHERE COALESCE(e.project_id, b.project_id) = $1`;
    await query(`DELETE FROM ai_job WHERE entry_id IN (${placeEntries})`, [projectId]);
    await query(`DELETE FROM sync_conflict WHERE entry_id IN (${placeEntries}) OR other_entry_id IN (${placeEntries})`, [projectId]);
    await query(`DELETE FROM field_entry WHERE entry_id IN (${placeEntries})`, [projectId]);
    await query(`DELETE FROM business WHERE project_id = $1`, [projectId]);
    await query(`DELETE FROM project WHERE project_id = $1`, [projectId]);
    await query(`DELETE FROM consent_record WHERE recorded_by = $1`, [agentId]);
    await pool.end();
  });

  it('the playbook seed file loads 30 cards, each with English and a Pijin text labelled DRAFT', async () => {
    const sql = fs.readFileSync(new URL('../db/seed/playbook_cards.sql', import.meta.url), 'utf8')
      .replace(/^BEGIN;$/m, '').replace(/^COMMIT;$/m, '');
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query(sql); // safe to run twice
      const { rows } = await client.query(
        `SELECT c.card_code, c.topic, t.lang, t.title FROM playbook_card c JOIN playbook_card_text t USING (card_id)
          WHERE c.card_code LIKE 'PB-%' ORDER BY c.sort_order, t.lang`);
      const codes = new Set(rows.map((r) => r.card_code));
      expect(codes.size).toBe(30);
      expect(rows).toHaveLength(60);
      for (const r of rows) {
        if (r.lang === 'pis') expect(r.title.endsWith(`(${DRAFT_MARKER})`), r.card_code).toBe(true);
        else expect(r.title, r.card_code).not.toContain('DRAFT');
      }
      expect(new Set(rows.map((r) => r.topic))).toEqual(new Set(['pricing', 'cash_flow', 'records', 'stock', 'customers', 'savings', 'team', 'visit_flow', 'group_sessions']));
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('answers a question inside the same sync with the fake driver, saves the cards used, logs the call, and bootstrap returns it', async () => {
    await settle();
    const okBefore = await logCount('ok');
    const q = question();
    const res = await sync({ questions: [q] });
    expect(res.status).toBe(200);
    expect(res.body.questions.saved).toEqual([q.question_id]);
    expect(res.body.questions_pending).toBe(0);
    expect(res.body.answers).toHaveLength(1);
    expect(res.body.answers[0]).toMatchObject({ question_id: q.question_id, answer_text: FAKE_ANSWER });

    const row = await qRow(q.question_id);
    expect(row.answer_text).toBe(FAKE_ANSWER);
    expect(row.answered_at).not.toBeNull();
    expect(row.card_ids).toContain(cardIds[0]); // the pricing card (the fixture's T-PRICE may match too)
    expect(row.card_ids).not.toContain(cardIds[1]); // not the family-money card
    expect(row.card_ids).toEqual(res.body.answers[0].card_ids.slice().sort((a, b) => a - b));
    expect(await logCount('ok')).toBe(okBefore + 1);

    const boot = await request(app).get('/field/api/bootstrap').set('Authorization', `Bearer ${agent.token}`);
    const mine = boot.body.questions.find((x) => x.question_id === q.question_id);
    expect(mine).toMatchObject({ answer_text: FAKE_ANSWER });
    expect(mine.card_ids.sort()).toEqual(row.card_ids.sort());
  });

  it('AI down: the sync still succeeds, the question stays unanswered, and the next sync answers it', async () => {
    await settle();
    const errBefore = await logCount('error');
    const q = question({ question_text: 'Family takes money from the cash box' });
    const e = await toWireEntryWithHash({
      entry_id: uuid(), entry_type: 'visit', project_id: projectId, business_id: null, entry_date: '2026-11-20',
      people_served: 5, latitude: -9.4319, longitude: 159.9556, gps_accuracy_m: 10, location_source: 'gps',
      note: 'Coach test visit', recorded_at: '2026-11-20T01:00:00.000Z', metrics: null, story: null, photo_ids: [], base_version: 0,
    }, []);

    process.env.AI_FAKE_FAIL = 'all';
    let res;
    try {
      res = await sync({ entries: [e], questions: [q] });
    } finally {
      delete process.env.AI_FAKE_FAIL;
    }
    expect(res.status).toBe(200);
    expect(res.body.results[0].status).toBe('accepted');      // the entry is not affected
    expect(res.body.questions.saved).toEqual([q.question_id]);
    expect(res.body.answers).toEqual([]);
    expect(res.body.questions_pending).toBe(1);
    expect((await qRow(q.question_id)).answer_text).toBeNull();
    expect(await logCount('error')).toBe(errBefore + 1);

    // Next sync, nothing new sent: the waiting question is retried and answered.
    const again = await sync({});
    expect(again.status).toBe(200);
    expect(again.body.answers.map((a) => a.question_id)).toEqual([q.question_id]);
    expect((await qRow(q.question_id)).answer_text).toBe(FAKE_ANSWER);
  });

  it('a timeout is logged as "timeout" and leaves the question for the next sync', async () => {
    await settle();
    const before = await logCount('timeout');
    const q = question();
    process.env.AI_FAKE_FAIL = 'timeout';
    try {
      const res = await sync({ questions: [q] });
      expect(res.status).toBe(200);
      expect(res.body.questions_pending).toBe(1);
    } finally {
      delete process.env.AI_FAKE_FAIL;
    }
    expect((await qRow(q.question_id)).answer_text).toBeNull();
    expect(await logCount('timeout')).toBe(before + 1);
    await settle();
  });

  it('the 15 s cap: a hung AI call is cut off at the budget, and slow calls stop before the budget runs out', async () => {
    expect(BUDGET_MS).toBe(15_000);
    await settle();

    // Hung call: never resolves. Budget scaled down to keep the test fast.
    const q1 = question();
    await sync({ questions: [q1] }); // answered by the fake driver...
    await query(`UPDATE coach_question SET answer_text = NULL, answered_at = NULL WHERE question_id = $1`, [q1.question_id]);
    await query(`DELETE FROM coach_question_card WHERE question_id = $1`, [q1.question_id]); // ...reset to waiting
    const hung = () => ({ complete: () => new Promise(() => {}) });
    let started = Date.now();
    const r1 = await answerQuestions({ userId: agentId, budgetMs: 1200, makeAi: hung });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(r1).toMatchObject({ answered: [], pending: 1, stopped: 'time' });
    expect((await qRow(q1.question_id)).answer_text).toBeNull();

    // Three questions, each call 400 ms, budget 1700 ms: two are answered, the
    // third isn't started (under 1 s left) and waits for the next sync.
    await query(`INSERT INTO coach_question (question_id, asked_by, lang, question_text, asked_at) VALUES
                   ($1, $3, 'en', 'How much stock to buy?', now() + interval '1 second'),
                   ($2, $3, 'en', 'Should I sell on credit?', now() + interval '2 seconds')`, [uuid(), uuid(), agentId]);
    const slow = () => ({ complete: () => new Promise((resolve) => setTimeout(() => resolve({ text: 'Slow answer. Next step: count stock.' }), 400)) });
    started = Date.now();
    const r2 = await answerQuestions({ userId: agentId, budgetMs: 1700, makeAi: slow });
    expect(Date.now() - started).toBeLessThan(1700);
    expect(r2.answered).toHaveLength(2);
    expect(r2.answered[0].question_id).toBe(q1.question_id); // oldest first
    expect(r2).toMatchObject({ pending: 1, stopped: 'time' });
    await settle();
  });

  it('a refused question gets the fixed "ask your supervisor" answer and the next question still runs', async () => {
    await settle();
    const ids2 = [uuid(), uuid()];
    await query(`INSERT INTO coach_question (question_id, asked_by, lang, question_text, asked_at) VALUES
                   ($1, $3, 'en', 'Something the model declines', now()),
                   ($2, $3, 'en', 'How much stock should I buy?', now() + interval '1 second')`, [...ids2, agentId]);
    let n = 0;
    const refuseFirst = () => ({ complete: async () => {
      n += 1;
      if (n === 1) throw new AiUnavailableError('Anthropic declined to answer (refusal)', null, { refused: true });
      return { text: 'Buy close to last week. Next step: check your sales book.' };
    } });
    const r = await answerQuestions({ userId: agentId, makeAi: refuseFirst });
    expect(r).toMatchObject({ pending: 0, stopped: null });
    expect((await qRow(ids2[0])).answer_text).toBe(DECLINED_ANSWER);
    expect((await qRow(ids2[0])).card_ids).toEqual([]);
    expect((await qRow(ids2[1])).answer_text).toMatch(/^Buy close/);
  });

  it('never sends names, the business name, phones, emails or GPS; does send the business numbers', async () => {
    await settle();
    // Someone this agent recorded consent for, with a guardian.
    const consent = toWireConsent({ consent_id: uuid(), person_name: 'Mere Tausinga', is_minor: true, guardian_name: 'John Kiriau',
      method: 'verbal', allow_website: false, allow_newsletter: false, given_at: '2026-11-01T00:00:00.000Z' });
    const metricsEntry = await toWireEntryWithHash({
      entry_id: uuid(), entry_type: 'business_metrics', project_id: null, business_id: bizId, entry_date: '2026-11-05',
      people_served: null, latitude: -9.43191, longitude: 159.95562, gps_accuracy_m: 8, location_source: 'gps',
      note: null, recorded_at: '2026-11-05T01:00:00.000Z', story: null, photo_ids: [], base_version: 0,
      metrics: { reporting_month: '2026-10-01', employee_count: 3, hours_worked: 160, revenue_sbd: 4200, cogs_sbd: 2100,
        wages_sbd: 900, other_costs_sbd: 150, roadblocks: null },
    }, []);
    const setup = await sync({ consents: [consent], entries: [metricsEntry] });
    expect(setup.body.results[0].status).toBe('accepted');

    const q = question({
      business_id: bizId,
      question_text: 'Mere from Tausinga Family Bakery (call John on +677 749 1234 or mere@gmail.com) asks how to price bread',
    });
    await query(`INSERT INTO coach_question (question_id, asked_by, business_id, lang, question_text, asked_at) VALUES ($1,$2,$3,'en',$4,now())`,
      [q.question_id, agentId, bizId, q.question_text]);

    const sent = [];
    const spy = () => ({ complete: async (args) => { sent.push(args); return createAi({ driver: 'fake', onCall: async () => null }).complete(args); } });
    const r = await answerQuestions({ userId: agentId, makeAi: spy });
    expect(r.answered).toHaveLength(1);
    expect(sent).toHaveLength(1);
    const all = `${sent[0].system}\n${sent[0].prompt}`;
    for (const secret of ['Mere', 'Tausinga', 'John', 'Kiriau', '749', 'gmail', 'Bakery', '-9.43', '159.95']) {
      expect(all, secret).not.toContain(secret);
    }
    expect(sent[0].prompt).toContain('[name] from [business] (call [name] on [phone] or [email]) asks how to price bread');
    expect(sent[0].prompt).toContain('Business numbers for 2026-10 (SBD):');
    expect(sent[0].prompt).toContain('- Revenue: 4200');
    expect(sent[0].prompt).toContain('- Cost of goods: 2100');
    expect(sent[0].prompt).toContain('- Hours worked: 160');
    expect(sent[0].feature).toBe('coach_answer');
  });

  it('helpful / seen feedback is saved for the asker only, and a re-send is harmless', async () => {
    await settle();
    const q = question();
    await sync({ questions: [q] });
    const res = await sync({ question_updates: [{ question_id: q.question_id, helpful: true, seen: true }] });
    expect(res.body.questions.updated).toEqual([q.question_id]);
    const first = await qRow(q.question_id);
    expect(first.helpful).toBe(true);
    expect(first.seen_at).not.toBeNull();

    // Changed to "not helpful"; seen_at keeps the first time.
    await sync({ question_updates: [{ question_id: q.question_id, helpful: false, seen: true }] });
    const second = await qRow(q.question_id);
    expect(second.helpful).toBe(false);
    expect(second.seen_at).toEqual(first.seen_at);

    // Another agent can't rate it; junk is ignored without failing the sync.
    const other = await signIn('agent@example.org');
    const res2 = await sync({ question_updates: [{ question_id: q.question_id, helpful: true, seen: true }, { question_id: 'nope' }] }, other);
    expect(res2.status).toBe(200);
    expect(res2.body.questions.updated).toEqual([]);
    expect((await qRow(q.question_id)).helpful).toBe(false);
  });
});
