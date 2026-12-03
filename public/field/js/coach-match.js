// Playbook card matching for the Coach (plan §7, #14). Pure functions, no DOM.
//
// Shared by BOTH sides, like canonical.js:
//   * the phone, offline: "Question saved" + the matching cards right away
//   * the server (lib/coach.js): the 3 cards whose text goes to the AI
// One file means the cards an agent sees offline are the same cards the
// answer later cites.
//
// Keyword overlap is enough for ~30 short cards (plan §7). No embeddings, no
// network, and it works the same in English and Pijin. (Python equivalent: a
// bag-of-words score with a stop-word list.)
//
// The v2 cards' line labels ("Say:", "Check:", "Next card:", ...) are left
// out (card-format.js stripLabels), or every card would match "check".
import { stripLabels } from './card-format.js';

// Pijin drafts carry this marker in their title until an SRCA staff member
// has checked them (plan §7). The phone shows it as a badge; removing it from
// the title in the card editor is how a card gets "approved".
export const DRAFT_MARKER = 'DRAFT, needs SRCA review.';

// Seed titles look like "Setem praes (DRAFT, needs SRCA review.)".
export function splitDraft(title = '') {
  const isDraft = title.includes(DRAFT_MARKER);
  if (!isDraft) return { title, isDraft };
  return { title: title.replace(` (${DRAFT_MARKER})`, '').replace(DRAFT_MARKER, '').trim(), isDraft };
}

// Words that say nothing about the topic, in English and Pijin.
const STOP = new Set(`
  the and for how what can could should would will does did doing done have has had are was were been being with that this
  these those from into about when where which who why your you our their they them she him her his its it's
  not but too very much many more most some any all just only also than then there here out off over under again
  get got make made want need know think sell help please thanks thank one two three per each
  blong mi iu hem nao long olsem wanem hao save fo tu fala oketa olketa iumi mifala bae bin stap garem
  ia hia nomoa tumas
`.split(/\s+/).filter(Boolean));

// Lowercase words of 3+ letters, minus stop words, with a light plural strip
// ("prices" -> "price", "sales" -> "sale") so near-matches still count.
export function tokens(text = '') {
  const words = String(text).toLowerCase().normalize('NFKC').replace(/[’']/g, '').match(/[\p{L}\p{N}]+/gu) || [];
  const out = new Set();
  for (let w of words) {
    if (w.length < 3 || STOP.has(w)) continue;
    if (w.length > 4 && w.endsWith('s') && !w.endsWith('ss')) w = w.slice(0, -1);
    out.add(w);
  }
  return out;
}

// cards: [{ card_id, topic, sort_order, is_active, texts: { en: {title, problem_signs,
// what_to_say, exercise}, pis: {...} } }] (the shape bootstrap sends and the
// phone stores). A question word in a card's title counts 3, in its topic 2,
// in its body 1; the question's own language counts fully and the other at
// half, so a Pijin question still finds an English-only card.
export function scoreCard(qTokens, card, lang = 'en') {
  let score = 0;
  const topic = tokens(String(card.topic || '').replace(/_/g, ' '));
  for (const [l, t] of Object.entries(card.texts || {})) {
    if (!t) continue;
    const weight = l === lang ? 1 : 0.5;
    const title = tokens(splitDraft(t.title).title);
    const body = tokens(stripLabels(`${t.problem_signs || ''}\n${t.what_to_say || ''}\n${t.exercise || ''}`));
    for (const w of qTokens) {
      if (title.has(w)) score += 3 * weight;
      else if (body.has(w)) score += 1 * weight;
    }
  }
  for (const w of qTokens) if (topic.has(w)) score += 2;
  return score;
}

// The n best cards for a question (only ones that share at least one word).
export function matchCards(question, cards, { lang = 'en', n = 3 } = {}) {
  const q = tokens(question);
  if (!q.size) return [];
  return cards
    .filter((c) => c.is_active !== false)
    .map((c) => ({ card: c, score: scoreCard(q, c, lang) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || (a.card.sort_order ?? 0) - (b.card.sort_order ?? 0) || a.card.card_id - b.card.card_id)
    .slice(0, n)
    .map((x) => x.card);
}

// Offline playbook search box: every word typed must appear somewhere in the
// card (title, body or topic, either language), so typing more narrows it.
export function searchCards(query, cards) {
  const active = cards.filter((c) => c.is_active !== false);
  // A card code ("PB-VIS", "pb-csh-01") finds cards by code: its parts are
  // too short to be search words.
  const code = String(query || '').trim().toUpperCase();
  if (/^[A-Z]{1,6}-[A-Z0-9-]*$/.test(code)) return active.filter((c) => String(c.card_code || '').startsWith(code));
  const q = tokens(query);
  if (!q.size) return active;
  return active.filter((c) => {
    const all = tokens([c.card_code, c.topic, ...Object.values(c.texts || {}).flatMap((t) => t ? [t.title, stripLabels(t.problem_signs), stripLabels(t.what_to_say), stripLabels(t.exercise)] : [])].join('\n').replace(/_/g, ' '));
    return [...q].every((w) => all.has(w) || [...all].some((a) => a.startsWith(w)));
  });
}
