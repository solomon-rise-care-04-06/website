// Coach screen (plan §4 screen 6, §7). Works fully offline:
//   * Playbook: cards by topic, search box, English / Pijin toggle. Pijin
//     texts are drafts and say so ("DRAFT, needs SRCA review.").
//   * Ask: the question is saved on this phone and the matching cards show
//     straight away. The AI answer arrives after a sync (the server answers
//     inside /field/api/sync, capped at 15 s; see lib/coach.js).
//   * Your questions: answers, the cards they used, and thumbs up / down.
// The tab badge counts answers the agent hasn't opened yet.
import { h, render, field, showErrors, announce } from './ui.js';
import * as store from './db.js';
import { matchCards, searchCards, splitDraft } from './coach-match.js';

const TOPICS = {
  pricing: 'Pricing', cash_flow: 'Cash flow', records: 'Records', stock: 'Stock',
  customers: 'Customers', savings: 'Savings and loans', team: 'Team',
};
const topicName = (t) => TOPICS[t] || String(t || 'Other').replace(/_/g, ' ');

const questionsFor = async (userId) => (await store.db()).getAllFromIndex('questions', 'user_id', userId);
const putQuestion = async (q) => (await store.db()).put('questions', q);

// Ask the app to sync soon (same event "Save on this phone" uses).
const requestSync = () => window.dispatchEvent(new Event('field:saved'));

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
// One card, in the chosen language (falls back to the other one).
// ---------------------------------------------------------------------------
function cardView(card, lang, { open = false } = {}) {
  const useLang = card.texts?.[lang] ? lang : (card.texts?.en ? 'en' : 'pis');
  const t = card.texts?.[useLang];
  if (!t) return null;
  const { title, isDraft } = splitDraft(t.title);
  return h('details', { class: 'srca-card coach-card', open, lang: useLang === 'pis' ? 'pis' : 'en' },
    h('summary', {}, h('span', { class: 'coach-card-title' }, title),
      isDraft ? h('span', { class: 'srca-badge coach-draft', lang: 'en' }, 'DRAFT, needs SRCA review.') : null,
      useLang !== lang ? h('span', { class: 'srca-help', lang: 'en' }, lang === 'pis' ? ' (no Pijin text yet)' : ' (Pijin only)') : null),
    h('dl', { class: 'coach-card-body' },
      h('dt', { lang: 'en' }, 'Signs'), h('dd', {}, t.problem_signs),
      h('dt', { lang: 'en' }, 'What to say'), h('dd', {}, t.what_to_say),
      h('dt', { lang: 'en' }, 'Exercise'), h('dd', {}, t.exercise)));
}

// ---------------------------------------------------------------------------
// The screen
// ---------------------------------------------------------------------------
export async function coachScreen({ user }) {
  const settings = await store.getSettings();
  let lang = settings.playbook_lang === 'pis' ? 'pis' : 'en';
  const cards = (await store.getRef('cards')).filter((c) => c.is_active !== false)
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.card_id - b.card_id);
  const byId = new Map(cards.map((c) => [c.card_id, c]));
  const businesses = (await store.getRef('businesses')).filter((b) => b.status !== 'archived');

  // Opening the Coach tab counts as seeing every answer that's there now.
  const mine = await questionsFor(user.user_id);
  for (const q of mine.filter((x) => x.answer && !x.seen)) {
    await putQuestion({ ...q, seen: true, update_pending: true });
  }
  await updateCoachBadge(user);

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
      askResult.replaceChildren(
        h('p', { class: 'srca-notice' }, 'Question saved, you’ll get an answer after the next sync.'),
        matches.length ? h('h3', {}, 'Cards that may help now') : h('p', {}, 'No playbook card matched. The answer will still come after the next sync.'),
        matches.map((c) => cardView(c, lang)));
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
      h('p', { class: 'coach-q-text', lang: q.lang === 'pis' ? 'pis' : 'en' }, q.question_text),
      q.answer
        ? [
          h('p', { class: 'coach-answer', lang: q.lang === 'pis' ? 'pis' : 'en' }, q.answer),
          h('p', { class: 'srca-help' }, 'Answer written by Claude (Anthropic, United States) from the SRCA playbook. Check it makes sense before you use it.'),
          used.length ? [h('p', { class: 'srca-label' }, 'Cards used'), used.map((c) => cardView(c, lang))] : null,
          h('div', { class: 'row', role: 'group', 'aria-label': 'Was this answer helpful?' },
            thumb(true, 'Helpful', '👍'), thumb(false, 'Not helpful', '👎')),
        ]
        : h('p', { class: 'srca-badge pill local' }, q.synced ? 'Waiting for an answer (next sync)' : 'Saved on this phone, not sent yet'));
  }

  // ---------- playbook ----------
  const search = h('input', { type: 'search', autocomplete: 'off' });
  const list = h('div', { id: 'coach-playbook' });
  const langBtn = (value, label) => h('button', {
    type: 'button', class: 'srca-button srca-button--secondary', 'aria-pressed': String(lang === value), dataset: { lang: value },
    onclick: async () => {
      lang = value;
      await store.saveSettings({ playbook_lang: value });
      langGroup.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.lang === value)));
      drawPlaybook();
      drawQuestions();
      announce(value === 'pis' ? 'Pijin. These texts are drafts.' : 'English.');
    },
  }, label);
  const langGroup = h('div', { class: 'row', role: 'group', 'aria-label': 'Playbook language' },
    langBtn('en', 'English'), langBtn('pis', 'Pijin'));
  const draftNote = h('p', { class: 'srca-notice', lang: 'en' }, 'The Pijin texts are drafts. DRAFT, needs SRCA review.');

  function drawPlaybook() {
    draftNote.hidden = lang !== 'pis';
    if (!cards.length) {
      list.replaceChildren(h('p', {}, 'The business playbook will appear here after the next sync.'));
      return;
    }
    const found = searchCards(search.value, cards);
    if (!found.length) { list.replaceChildren(h('p', {}, 'No cards match that search.')); return; }
    const topics = [...new Set(found.map((c) => c.topic))];
    list.replaceChildren(
      h('p', { class: 'srca-help', role: 'status' }, `${found.length} ${found.length === 1 ? 'card' : 'cards'}`),
      topics.map((t) => [h('h3', {}, topicName(t)), found.filter((c) => c.topic === t).map((c) => cardView(c, lang))]));
  }
  search.addEventListener('input', drawPlaybook);

  render(
    h('h1', {}, 'Coach'),
    h('section', { 'aria-labelledby': 'ask-h' }, h('h2', { id: 'ask-h' }, 'Ask a question'), askForm, askResult),
    h('section', { 'aria-labelledby': 'qs-h' }, h('h2', { id: 'qs-h' }, 'Your questions'), qList),
    h('section', { 'aria-labelledby': 'pb-h' },
      h('h2', { id: 'pb-h' }, 'Playbook'), langGroup, draftNote,
      field({ id: 'coach-search', label: 'Search the playbook', input: search }),
      list));
  await drawQuestions();
  drawPlaybook();
}
