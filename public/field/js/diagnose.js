// "Find the right card" (Coach). Five yes/no questions, one per screen, in
// the order an agent would check them on a first visit. The first "yes"
// opens that question's card; five "no"s end with a pointer to search and
// the Ask form. Everything is here, so it works with no signal.
//
// The Pijin questions are drafts, like the Pijin card texts: SRCA staff
// should check them (DRAFT, needs SRCA review.). To change a question or
// the card it leads to, edit this list; the tests check every code exists
// in db/seed/playbook-cards-v2.js.
export const QUESTIONS = [
  {
    card: 'PB-CSH-01',
    en: 'Does business money and family money come out of the same tin, pocket or bag?',
    pis: 'Mani blong bisnis an mani blong famili hem kam aot long semsem tin, poket o bag?',
  },
  {
    card: 'PB-REC-01',
    en: 'Are sales kept only in the owner’s head, with nothing written down?',
    pis: 'Sel hem stap long hed blong ona nomoa, an no eni samting hem raet daon?',
  },
  {
    card: 'PB-PRC-01',
    en: 'Is the price a guess, or copied from another seller, without adding up the costs?',
    pis: 'Praes hem ges nomoa, o hem kopi from nara seller, an no ademap kost?',
  },
  {
    card: 'PB-STK-01',
    en: 'Does stock often run out on busy days, or go bad before it sells?',
    pis: 'Stok hem save finis long bisi dei, o hem spoel bifoa hem sel?',
  },
  {
    card: 'PB-CUS-02',
    en: 'Do customers come once and not come back?',
    pis: 'Kastama kam wantaem nomoa an no kam bak moa?',
  },
];

// step: 1-based. Returns what the screen needs, or the end state.
//   { done: false, step, total, question: { text, card } }
//   { done: true, total }
export function diagnoseStep(step, lang = 'en') {
  const n = Number(step);
  const total = QUESTIONS.length;
  if (!Number.isInteger(n) || n < 1 || n > total) return { done: true, total };
  const q = QUESTIONS[n - 1];
  return { done: false, step: n, total, question: { text: lang === 'pis' ? q.pis : q.en, card: q.card } };
}

// Where each answer goes: "yes" opens the card, "no" the next question (or
// the end screen after the last one).
export function nextAfter(step, answer) {
  const n = Number(step);
  if (answer === 'yes') return { card: QUESTIONS[n - 1]?.card || null };
  return n >= QUESTIONS.length ? { done: true } : { step: n + 1 };
}
