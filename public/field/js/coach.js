// Coach (plan §4 screen 6, §7). Works fully offline. Three screens:
//   #/coach              Coach home: playbook search, "Find the right card",
//                        first-visit quick wins, every card by topic, then
//                        the Ask form and "Your questions".
//   #/coach/card/<code>  One card as four numbered steps (card-format.js),
//                        with "Record the commitment" pinned at the bottom.
//   #/coach/find/<n>     "Find the right card": five yes/no questions
//                        (diagnose.js), one per screen.
// Pijin texts are drafts and say so ("DRAFT, needs SRCA review."). The AI
// answer to a question arrives after a sync (lib/coach.js). The tab badge
// counts answers the agent hasn't opened yet.
import { h, fill, render, field, showErrors, announce } from './ui.js';
import * as store from './db.js';
import { matchCards, searchCards, splitDraft, DRAFT_MARKER } from './coach-match.js';
import { parseCard, commitmentNote } from './card-format.js';
import { diagnoseStep, nextAfter } from './diagnose.js';
import { setEntryPrefill } from './router.js';

// Topics in the order Coach home lists them. Unknown topics go last.
const TOPICS = {
  visit_flow: 'Visit flow', pricing: 'Pricing', cash_flow: 'Cash flow', records: 'Records', stock: 'Stock',
  customers: 'Customers', savings: 'Savings and loans', team: 'Team', group_sessions: 'Group sessions',
};
const topicName = (t) => TOPICS[t] || String(t || 'Other').replace(/_/g, ' ');
const topicRank = (t) => { const i = Object.keys(TOPICS).indexOf(t); return i === -1 ? 99 : i; };

// "First visit: quick wins": four cards that take one visit and show a
// result by the next one.
export const QUICK_WINS = ['PB-CSH-01', 'PB-STK-03', 'PB-CUS-02', 'PB-PRC-01'];

const questionsFor = async (userId) => (await store.db()).getAllFromIndex('questions', 'user_id', userId);
const putQuestion = async (q) => (await store.db()).put('questions', q);

// Ask the app to sync soon (same event "Save on this phone" uses).
const requestSync = () => window.dispatchEvent(new Event('field:saved'));

// The business the agent picked on a card stays picked for the next card
// in the same visit (until the app is closed).
let visitBusinessId = '';

// ---------------------------------------------------------------------------
// Badge on the Coach tab: number of answers not yet seen.
// ---------------------------------------------------------------------------
export async function updateCoachBadge(user) {
  const badge = document.getElementById('coach-badge');
  if (!badge) return;
  const n = user ? (await questionsFor(user.user_id)).filter((q) => q.answer && !q.seen).length : 0;
  badge.hidden = n === 0;
  // The number is visible; screen readers get the words too.
  badge.replaceChildren(String(n), h('span', { class: 'srca-visually-hidden' }, n === 1 ? ' new answer' : ' new answers'));
}

// ---------------------------------------------------------------------------
// Shared pieces
// ---------------------------------------------------------------------------
async function loadCards() {
  return (await store.getRef('cards')).filter((c) => c.is_active !== false)
    .sort((a, b) => topicRank(a.topic) - topicRank(b.topic) || (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.card_id - b.card_id);
}

async function currentLang() {
  return (await store.getSettings()).playbook_lang === 'pis' ? 'pis' : 'en';
}

// The card's text in the chosen language, or the other one if it has none.
function textFor(card, lang) {
  const useLang = card.texts?.[lang] ? lang : (card.texts?.en ? 'en' : 'pis');
  const t = card.texts?.[useLang];
  return t ? { t, useLang, ...splitDraft(t.title) } : null;
}

const htmlLang = (l) => (l === 'pis' ? 'pis' : 'en');
const draftBadge = () => h('span', { class: 'srca-badge coach-draft', lang: 'en' }, DRAFT_MARKER);
const fallbackNote = (lang, useLang) => (useLang !== lang
  ? h('span', { class: 'srca-help', lang: 'en' }, lang === 'pis' ? '(no Pijin text yet)' : '(Pijin only)') : null);

// English / Pijin buttons. onChange(lang) redraws what's on screen.
function langToggle(lang, onChange) {
  const group = h('div', { class: 'row', role: 'group', 'aria-label': 'Playbook language' });
  const btn = (value, label) => h('button', {
    type: 'button', class: 'srca-button srca-button--secondary', 'aria-pressed': String(lang === value), dataset: { lang: value },
    onclick: async () => {
      await store.saveSettings({ playbook_lang: value });
      group.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.lang === value)));
      announce(value === 'pis' ? 'Pijin. These texts are drafts.' : 'English.');
      onChange(value);
    },
  }, label);
  group.append(btn('en', 'English'), btn('pis', 'Pijin'));
  return group;
}

// One card as a row in a list: title, code, draft badge. Opens the card.
function cardLink(card, lang) {
  const x = textFor(card, lang);
  if (!x) return null;
  return h('li', {},
    h('a', { href: `#/coach/card/${encodeURIComponent(card.card_code)}`, class: 'coach-card-link', lang: htmlLang(x.useLang) },
      h('span', { class: 'coach-card-name' },
        h('span', { class: 'coach-card-title' }, x.title),
        x.isDraft ? draftBadge() : null,
        fallbackNote(lang, x.useLang)),
      h('span', { class: 'meta', lang: 'en' }, card.card_code)));
}
const cardList = (cards, lang) => h('ul', { class: 'entry-list coach-cards' }, cards.map((c) => cardLink(c, lang)));

// "No signal" bar. It follows the connection while it's on screen.
function offlineBar(count) {
  const bar = h('p', { class: 'banner warn coach-offline', id: 'coach-offline', role: 'status' },
    `No signal. All ${count} ${count === 1 ? 'card works' : 'cards work'} offline.`);
  bar.hidden = navigator.onLine;
  const update = () => {
    if (!bar.isConnected) { window.removeEventListener('online', update); window.removeEventListener('offline', update); return; }
    bar.hidden = navigator.onLine;
  };
  window.addEventListener('online', update);
  window.addEventListener('offline', update);
  return bar;
}

const backToCoach = () => h('p', {}, h('a', { href: '#/coach', class: 'coach-back' }, h('span', { 'aria-hidden': 'true' }, '← '), 'Coach'));

// ---------------------------------------------------------------------------
// Coach home
// ---------------------------------------------------------------------------
export async function coachScreen({ user }) {
  let lang = await currentLang();
  const cards = await loadCards();
  const byId = new Map(cards.map((c) => [c.card_id, c]));
  const byCode = new Map(cards.map((c) => [c.card_code, c]));
  const businesses = (await store.getRef('businesses')).filter((b) => b.status !== 'archived');

  // Opening the Coach tab counts as seeing every answer that's there now.
  const mine = await questionsFor(user.user_id);
  for (const q of mine.filter((x) => x.answer && !x.seen)) {
    await putQuestion({ ...q, seen: true, update_pending: true });
  }
  await updateCoachBadge(user);

  // ---------- playbook: search, Find the right card, quick wins, all cards ----------
  const search = h('input', { type: 'search', autocomplete: 'off' });
  const list = h('div', { id: 'coach-playbook' });
  const draftNote = h('p', { class: 'srca-notice', lang: 'en' }, `The Pijin texts are drafts. ${DRAFT_MARKER}`);

  function drawPlaybook() {
    draftNote.hidden = lang !== 'pis';
    if (!cards.length) {
      list.replaceChildren(h('p', {}, 'The business playbook will appear here after the next sync.'));
      return;
    }
    const query = search.value.trim();
    if (query) {
      const found = searchCards(query, cards);
      fill(list,
        h('p', { class: 'srca-help', role: 'status' }, `${found.length} ${found.length === 1 ? 'card' : 'cards'}`),
        found.length ? cardList(found, lang) : h('p', {}, 'No cards match that search.'));
      return;
    }
    const quick = QUICK_WINS.map((code) => byCode.get(code)).filter(Boolean);
    const topics = [...new Set(cards.map((c) => c.topic))];
    fill(list,
      h('p', { class: 'srca-help', role: 'status' }, `${cards.length} ${cards.length === 1 ? 'card' : 'cards'}`),
      h('section', { class: 'form-card coach-find', 'aria-labelledby': 'find-h' },
        h('h2', { id: 'find-h' }, 'Find the right card'),
        h('p', {}, 'Five yes/no questions. The first “yes” opens the card for this visit.'),
        h('a', { class: 'srca-button big', href: '#/coach/find/1' }, 'Start the questions')),
      quick.length ? h('section', { 'aria-labelledby': 'quick-h' },
        h('h2', { id: 'quick-h' }, 'First visit: quick wins'),
        cardList(quick, lang)) : null,
      h('section', { 'aria-labelledby': 'all-h' },
        h('h2', { id: 'all-h' }, 'All cards by topic'),
        topics.map((t) => {
          const inTopic = cards.filter((c) => c.topic === t);
          return [h('h3', {}, `${topicName(t)} (${inTopic.length})`), cardList(inTopic, lang)];
        })));
  }
  search.addEventListener('input', drawPlaybook);

  // ---------- ask ----------
  const text = h('textarea', { rows: 4, maxlength: 2000, required: true });
  const biz = h('select', {},
    h('option', { value: '' }, 'General question (no business)'),
    businesses.map((b) => h('option', { value: String(b.business_id) }, b.name)));
  const askResult = h('div', { id: 'ask-result', role: 'status' });
  const askForm = h('form', {
    novalidate: true,
    onsubmit: async (e) => {
      e.preventDefault();
      const value = text.value.trim();
      if (!showErrors(askForm, value ? {} : { 'coach-q': 'Type your question.' })) return;
      const q = {
        question_id: crypto.randomUUID(), user_id: user.user_id, question_text: value, lang,
        business_id: biz.value ? Number(biz.value) : null, asked_at: new Date().toISOString(),
        synced: false, answer: null, seen: false, helpful: null,
      };
      await putQuestion(q);
      text.value = '';
      const matches = matchCards(value, cards, { lang, n: 3 });
      fill(askResult,
        h('p', { class: 'srca-notice' }, 'Question saved, you’ll get an answer after the next sync.'),
        matches.length ? [h('h3', {}, 'Cards that may help now'), cardList(matches, lang)]
          : h('p', {}, 'No playbook card matched. The answer will still come after the next sync.'));
      announce('Question saved.');
      drawQuestions();
      requestSync();
    },
  },
  field({ id: 'coach-q', label: 'Your question', hint: 'Don’t include names or phone numbers. Write about the business, not the people. After the next sync, your question goes to Claude, an AI from Anthropic, in the United States, with names and phone numbers removed.', input: text }),
  field({ id: 'coach-biz', label: 'Which business is it about?', hint: 'Optional. The business name is never sent to the AI, only its numbers.', input: biz }),
  h('button', { type: 'submit', class: 'srca-button big' }, 'Save question'));

  // ---------- your questions ----------
  const qList = h('div', { id: 'coach-questions' });
  async function drawQuestions() {
    const qs = (await questionsFor(user.user_id)).sort((a, b) => (b.asked_at || '').localeCompare(a.asked_at || ''));
    if (!qs.length) { qList.replaceChildren(h('p', {}, 'No questions yet.')); return; }
    qList.replaceChildren(h('ul', { class: 'entry-list coach-qs' }, qs.map((q) => questionItem(q))));
  }
  function questionItem(q) {
    const thumb = (value, label, icon) => h('button', {
      type: 'button', class: 'srca-button srca-button--secondary', 'aria-pressed': String(q.helpful === value),
      onclick: async () => {
        const next = q.helpful === value ? null : value; // pressing again clears it
        const fresh = (await (await store.db()).get('questions', q.question_id)) || q;
        await putQuestion({ ...fresh, helpful: next, seen: true, update_pending: true });
        announce(next === null ? 'Feedback cleared.' : 'Thanks for the feedback.');
        drawQuestions();
        requestSync();
      },
    }, h('span', { 'aria-hidden': 'true' }, `${icon} `), label);
    const used = (q.card_ids || []).map((id) => byId.get(id)).filter(Boolean);
    return h('li', { class: 'srca-card' },
      h('p', { class: 'coach-q-text', lang: htmlLang(q.lang) }, q.question_text),
      q.answer
        ? [
          h('p', { class: 'coach-answer', lang: htmlLang(q.lang) }, q.answer),
          h('p', { class: 'srca-help' }, 'Answer written by Claude (Anthropic, United States) from the SRCA playbook. Check it makes sense before you use it.'),
          used.length ? [h('p', { class: 'srca-label' }, 'Cards used'), cardList(used, lang)] : null,
          h('div', { class: 'row', role: 'group', 'aria-label': 'Was this answer helpful?' },
            thumb(true, 'Helpful', '👍'), thumb(false, 'Not helpful', '👎')),
        ]
        : h('p', { class: 'srca-badge pill local' }, q.synced ? 'Waiting for an answer (next sync)' : 'Saved on this phone, not sent yet'));
  }

  const langGroup = langToggle(lang, (value) => { lang = value; drawPlaybook(); drawQuestions(); });

  render(
    h('h1', {}, 'Coach'),
    langGroup, draftNote,
    offlineBar(cards.length),
    h('section', { 'aria-labelledby': 'pb-h' },
      h('h2', { id: 'pb-h', class: 'srca-visually-hidden' }, 'Playbook'),
      field({ id: 'coach-search', label: 'Search the playbook', input: search }),
      list),
    h('section', { 'aria-labelledby': 'ask-h' }, h('h2', { id: 'ask-h' }, 'Ask the Coach'), askForm, askResult),
    h('section', { 'aria-labelledby': 'qs-h' }, h('h2', { id: 'qs-h' }, 'Your questions'), qList));
  await drawQuestions();
  drawPlaybook();
}

// ---------------------------------------------------------------------------
// One card
// ---------------------------------------------------------------------------
export async function coachCardScreen({ code }) {
  const lang = await currentLang();
  const cards = await loadCards();
  const byCode = new Map(cards.map((c) => [c.card_code, c]));
  const card = byCode.get(code);
  const x = card && textFor(card, lang);
  if (!x) {
    render(backToCoach(), h('h1', {}, 'Card not found'),
      h('p', {}, `Card ${code || ''} isn’t on this phone. It may arrive with the next sync.`));
    return;
  }
  const parsed = parseCard(x.t);
  const L = htmlLang(x.useLang);

  const section = (n, title, ...body) => h('section', { class: 'form-card coach-step', 'aria-labelledby': `step-${n}` },
    h('h2', { id: `step-${n}` }, h('span', { class: 'coach-step-n' }, `${n}.`), ` ${title}`), ...body);

  let body;
  if (parsed.v2) {
    const { look, say, doIt, close } = parsed;
    const next = close.nextCard && byCode.get(close.nextCard);
    const nextX = next && textFor(next, lang);
    body = [
      section(1, 'Look, then ask',
        h('p', { lang: L }, look.see),
        look.ask.length ? h('div', { class: 'coach-ask', role: 'group', 'aria-labelledby': 'ask-first-h' },
          h('h3', { id: 'ask-first-h' }, 'Ask first'),
          h('ul', { lang: L }, look.ask.map((q) => h('li', {}, q)))) : null),
      section(2, 'Say it simply',
        h('p', { class: 'coach-say', lang: L }, say.say),
        say.check ? h('p', {}, h('strong', {}, 'Check: '), h('span', { lang: L }, say.check)) : null,
        say.example ? h('div', { class: 'coach-example' }, h('h3', {}, 'Local example'), h('p', { lang: L }, say.example)) : null),
      section(3, 'Do it together now',
        doIt.needs.length ? [
          h('h3', { id: 'needs-h', class: 'coach-small-h' }, 'Needs'),
          h('ul', { class: 'coach-needs', 'aria-labelledby': 'needs-h', lang: L }, doIt.needs.map((n) => h('li', {}, n)))] : null,
        h('ol', { class: 'coach-steps', lang: L }, doIt.steps.map((s) => h('li', {}, s)))),
      section(4, 'Close with one step',
        h('dl', { class: 'kv coach-close' },
          close.commit ? [h('dt', {}, 'They commit to'), h('dd', { lang: L }, close.commit)] : null,
          close.nextCheck ? [h('dt', {}, 'Next visit, check'), h('dd', { lang: L }, close.nextCheck)] : null),
        close.nextCard ? h('p', {}, 'Next card: ',
          nextX ? h('a', { href: `#/coach/card/${encodeURIComponent(next.card_code)}`, class: 'coach-link', lang: htmlLang(nextX.useLang) }, `${nextX.title} (${next.card_code})`)
            : h('span', {}, `${close.nextCard} (not on this phone yet)`)) : null),
    ];
  } else {
    // A card in the old free-text shape: the three texts as before.
    body = h('section', { class: 'form-card' },
      h('dl', { class: 'coach-card-body', lang: L },
        h('dt', { lang: 'en' }, 'Signs'), h('dd', {}, parsed.plain.problem_signs),
        h('dt', { lang: 'en' }, 'What to say'), h('dd', {}, parsed.plain.what_to_say),
        h('dt', { lang: 'en' }, 'Exercise'), h('dd', {}, parsed.plain.exercise)));
  }

  // The business being visited (optional): "Record the commitment" picks it
  // as the place of the new visit entry.
  const businesses = (await store.getRef('businesses')).filter((b) => b.status !== 'archived');
  const bizSelect = h('select', { onchange: () => { visitBusinessId = bizSelect.value; } },
    h('option', { value: '' }, 'Not a business visit / choose later'),
    businesses.map((b) => h('option', { value: String(b.business_id) }, b.name)));
  bizSelect.value = businesses.some((b) => String(b.business_id) === visitBusinessId) ? visitBusinessId : '';

  const record = () => {
    // The note is in English (staff read it), from the English text when
    // the card has one, so it reads the same whichever language is shown.
    const en = card.texts?.en ? parseCard(card.texts.en) : parsed;
    setEntryPrefill({
      entry_type: 'visit',
      business_id: bizSelect.value ? Number(bizSelect.value) : null,
      note: commitmentNote(card.card_code, en.v2 ? en : parsed),
    });
    location.hash = '#/new';
  };

  render(
    backToCoach(),
    h('h1', { lang: L }, x.title),
    h('p', { class: 'coach-card-meta' }, h('span', {}, `${card.card_code} · ${topicName(card.topic)}`),
      x.isDraft ? draftBadge() : null, fallbackNote(lang, x.useLang)),
    langToggle(lang, () => coachCardScreen({ code })),
    // Near the top, not above the pinned button: there, the sticky button
    // would cover it on a short card (axe target-size).
    field({ id: 'coach-visit-biz', label: 'Business you’re visiting (optional)', hint: 'Used as the place when you record the commitment.', input: bizSelect }),
    body,
    h('div', { class: 'coach-pinned' },
      h('button', { type: 'button', class: 'srca-button big', onclick: record }, 'Record the commitment')));
}

// ---------------------------------------------------------------------------
// Find the right card
// ---------------------------------------------------------------------------
export async function diagnoseScreen({ step }) {
  const lang = await currentLang();
  const cards = await loadCards();
  const byCode = new Map(cards.map((c) => [c.card_code, c]));
  const s = diagnoseStep(step, lang);
  const progress = (value) => [
    h('p', { id: 'find-progress-label', class: 'srca-help' }, s.done ? 'All 5 questions answered' : `Question ${value} of ${s.total}`),
    h('progress', { class: 'coach-progress', max: String(s.total), value: String(value), 'aria-labelledby': 'find-progress-label' }),
  ];

  if (s.done) {
    render(backToCoach(), h('h1', {}, 'Find the right card'), progress(s.total),
      h('p', { class: 'coach-question' }, 'No card matched these questions.'),
      h('p', {}, 'Search the playbook or ask the Coach when you have signal.'),
      h('div', { class: 'stack' },
        h('a', { class: 'srca-button big', href: '#/coach' }, 'Back to Coach'),
        h('a', { class: 'srca-button srca-button--secondary big', href: '#/coach/find/1' }, 'Start again')));
    return;
  }

  const card = byCode.get(s.question.card);
  const x = card && textFor(card, lang);
  const cardHref = `#/coach/card/${encodeURIComponent(s.question.card)}`;
  const no = nextAfter(s.step, 'no');
  render(
    backToCoach(),
    h('h1', {}, 'Find the right card'),
    progress(s.step),
    h('p', { class: 'coach-question', id: 'find-q', lang: htmlLang(lang) }, s.question.text),
    lang === 'pis' ? h('p', { class: 'srca-help', lang: 'en' }, `Pijin question: ${DRAFT_MARKER}`) : null,
    h('p', {}, 'If yes, this visit uses: ',
      x ? h('a', { href: cardHref, class: 'coach-link', lang: htmlLang(x.useLang) }, `${x.title}, ${card.card_code}`)
        : h('span', {}, `${s.question.card} (not on this phone yet)`)),
    h('div', { class: 'coach-answers', role: 'group', 'aria-labelledby': 'find-q' },
      h('a', { class: 'srca-button big', href: cardHref }, 'Yes'),
      h('a', { class: 'srca-button srca-button--secondary big', href: no.done ? '#/coach/find/done' : `#/coach/find/${no.step}` }, 'No')));
}
