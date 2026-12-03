// Coach card layout (cards v2). Pure functions, no DOM, no network.
//
// A card still has playbook_card_text's four columns (title, problem_signs,
// what_to_say, exercise). Inside the three text columns, each line starts
// with a fixed label, and the phone turns that into numbered steps:
//
//   problem_signs   You'll see: <what the agent notices>
//                   Ask first:
//                   <one question per line>
//
//   what_to_say     Say: <the main message, in plain words>
//                   Check: <how the agent checks it was understood>
//                   Local example: <optional; hidden if empty or [placeholder]>
//
//   exercise        Needs: <a>, <b>, <c>
//                   Do it together now:
//                   1. <step>
//                   2. <step>
//                   They commit to: <one small action>
//                   Next visit, check: <what to look at next time>
//                   Next card: <card code>
//
// The labels stay in English in BOTH languages: they mark the layout, and
// the phone shows its own section headings. A card in the old free-text
// shape (no labels) still works: parseCard() says so and the phone shows the
// plain text, as before.
//
// Shared by the phone (coach.js shows the card, coach-match.js leaves the
// labels out of search) and the tests. (Python equivalent: a small
// line-by-line parser returning a dict, or None for the old shape.)

// Label -> field name. Order doesn't matter; each column accepts its own.
const SIGNS_LABELS = { "you'll see": 'see', 'ask first': 'ask' };
const SAY_LABELS = { say: 'say', check: 'check', 'local example': 'example' };
const EXERCISE_LABELS = {
  needs: 'needs', 'do it together now': 'steps', 'they commit to': 'commit',
  'next visit, check': 'nextCheck', 'next card': 'nextCard',
};
// The fields that hold a list (one item per line) rather than a sentence.
const LISTS = new Set(['ask', 'steps']);

const ALL_LABELS = [...Object.keys(SIGNS_LABELS), ...Object.keys(SAY_LABELS), ...Object.keys(EXERCISE_LABELS)];
// "Label: rest" at the start of a line, any case, curly or straight apostrophe.
const escapeLabel = (l) => l.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/'/g, "['’]");
const LABEL_RE = new RegExp(`^\\s*(${ALL_LABELS.map(escapeLabel).join('|')})\\s*:\\s*`, 'i');

// "1. Step", "2) Step", "- Step", "• Step" -> "Step"
const stripBullet = (s) => s.replace(/^\s*(?:\d{1,2}[.)]|[-•*])\s+/, '').trim();
const normLabel = (s) => s.toLowerCase().replace(/’/g, "'").replace(/\s+/g, ' ').trim();

// One column -> { field: value }, or null when a line before the first
// label isn't labelled (the old free-text shape) or a label belongs to
// another column.
function parseColumn(text, labels) {
  const lines = String(text ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out = {};
  let current = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(LABEL_RE);
    if (m) {
      const name = labels[normLabel(m[1])];
      if (!name) return null;
      current = name;
      const rest = line.slice(m[0].length).trim();
      if (LISTS.has(name)) {
        out[name] = out[name] || [];
        if (rest) out[name].push(stripBullet(rest));
      } else {
        out[name] = out[name] ? `${out[name]} ${rest}`.trim() : rest;
      }
      continue;
    }
    if (!current) return null; // text before any label: old shape
    if (LISTS.has(current)) out[current].push(stripBullet(line));
    else out[current] = `${out[current]} ${line}`.trim();
  }
  return out;
}

// An empty or placeholder "Local example" is hidden on the phone. The seed
// uses "[add one from a real SRCA visit]"; staff may also leave "TBC", "-"
// or "..." while they find a real one.
export function isPlaceholder(text) {
  const s = String(text ?? '').trim();
  if (!s) return true;
  if (/^[[<{(].*[\]>})]$/.test(s)) return true;
  if (/^[\s\-–—.…_?x]*$/i.test(s)) return true;
  return /^(tbc|tbd|tba|todo|none|n\/?a|placeholder)\b/i.test(s) || /\bplaceholder\b/i.test(s);
}

// Card codes look like PB-PRC-01; anything else in "Next card:" is ignored.
export const CARD_CODE_RE = /^[A-Z]{1,6}(?:-[A-Z0-9]{1,6}){1,3}$/;

// texts: one language's { title, problem_signs, what_to_say, exercise }.
// Returns { v2: true, look, say, doIt, close } when all three columns use the
// layout (with at least "You'll see", "Say" and one step), otherwise
// { v2: false, plain } with the three texts unchanged.
export function parseCard(texts = {}) {
  const plain = {
    problem_signs: texts.problem_signs || '', what_to_say: texts.what_to_say || '', exercise: texts.exercise || '',
  };
  const signs = parseColumn(texts.problem_signs, SIGNS_LABELS);
  const say = parseColumn(texts.what_to_say, SAY_LABELS);
  const ex = parseColumn(texts.exercise, EXERCISE_LABELS);
  if (!signs?.see || !say?.say || !ex?.steps?.length) return { v2: false, plain };
  const nextCard = String(ex.nextCard || '').trim().replace(/[.\s]+$/, '').toUpperCase();
  return {
    v2: true,
    look: { see: signs.see, ask: (signs.ask || []).filter(Boolean) },
    say: { say: say.say, check: say.check || '', example: isPlaceholder(say.example) ? '' : say.example },
    doIt: {
      needs: String(ex.needs || '').split(/[,;]/).map((s) => s.trim()).filter(Boolean),
      steps: ex.steps.filter(Boolean),
    },
    close: {
      commit: ex.commit || '', nextCheck: ex.nextCheck || '',
      nextCard: CARD_CODE_RE.test(nextCard) ? nextCard : '',
    },
  };
}

// The visit note "Record the commitment" pre-fills. The agent can change it
// before saving. Old-shape cards have no commitment line, so the note stops
// at "Commitment: " for the agent to finish.
const sentence = (s) => String(s || '').trim().replace(/[.!?。\s]+$/, '');
export function commitmentNote(code, card) {
  const commit = sentence(card?.close?.commit);
  const check = sentence(card?.close?.nextCheck);
  if (!commit) return `Card ${code}. Commitment:`;
  return `Card ${code}. Commitment: ${commit}.${check ? ` Next visit check: ${check}.` : ''}`;
}

// The text without its labels, for keyword search and matching: otherwise
// every card would "contain" the words see, ask, say, check, needs, next.
export function stripLabels(text = '') {
  return String(text).split(/\r?\n/).map((l) => l.replace(LABEL_RE, '')).join('\n');
}
