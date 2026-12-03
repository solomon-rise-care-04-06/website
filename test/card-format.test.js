// Coach cards v2: the card layout parser (public/field/js/card-format.js),
// the 30 cards' text (db/seed/playbook-cards-v2.js), the SQL built from it,
// and the "Find the right card" questions (public/field/js/diagnose.js).
// Pure: no database, no browser.
import fs from 'fs';
import { createRequire } from 'module';
import { describe, expect, it } from 'vitest';
import { parseCard, commitmentNote, isPlaceholder, stripLabels, CARD_CODE_RE } from '../public/field/js/card-format.js';
import { QUESTIONS, diagnoseStep, nextAfter } from '../public/field/js/diagnose.js';
import { DRAFT_MARKER, searchCards, matchCards } from '../public/field/js/coach-match.js';

const require = createRequire(import.meta.url);
const { CARDS, NEW_CODES } = require('../db/seed/playbook-cards-v2.js');
const { OUT } = require('../db/seed/build-playbook-sql.js');

const V2 = {
  title: 'Price that covers every cost',
  problem_signs: "You’ll see: The owner sells a lot\nbut nothing is left.\nAsk first:\nHow did you choose this price?\n- What does one batch cost?",
  what_to_say: 'Say: Add up every cost.\nCheck: Ask them why.\nLocal example: Mary in Auki added fuel and found she lost 2 SBD a loaf.',
  exercise: 'Needs: notebook, pen; calculator\nDo it together now:\n1. Pick one product.\n2) List every cost.\nAdd them up.\nThey commit to: Cost one more product.\nNext visit, check: Ask to see the list.\nNext card: pb-prc-02.',
};

describe('card-format: parseCard', () => {
  it('reads the v2 layout into the four steps', () => {
    const c = parseCard(V2);
    expect(c.v2).toBe(true);
    expect(c.look).toEqual({ see: 'The owner sells a lot but nothing is left.', ask: ['How did you choose this price?', 'What does one batch cost?'] });
    expect(c.say).toEqual({ say: 'Add up every cost.', check: 'Ask them why.', example: 'Mary in Auki added fuel and found she lost 2 SBD a loaf.' });
    expect(c.doIt).toEqual({ needs: ['notebook', 'pen', 'calculator'], steps: ['Pick one product.', 'List every cost.', 'Add them up.'] });
    expect(c.close).toEqual({ commit: 'Cost one more product.', nextCheck: 'Ask to see the list.', nextCard: 'PB-PRC-02' });
  });

  it('accepts one "Ask first:" line per question too, and labels in any case', () => {
    const c = parseCard({ ...V2, problem_signs: "you'll see: Stock goes bad.\nASK FIRST: What ran out?\nAsk first: What did you throw away?" });
    expect(c.look).toEqual({ see: 'Stock goes bad.', ask: ['What ran out?', 'What did you throw away?'] });
  });

  it('hides an empty or placeholder local example', () => {
    for (const example of ['', '[add one from a real SRCA visit]', 'TBC', '...', '-', '(placeholder)', 'todo: ask Heidi']) {
      const c = parseCard({ ...V2, what_to_say: `Say: Add it up.\nLocal example: ${example}` });
      expect(c.say.example, example).toBe('');
    }
    expect(isPlaceholder('Grace keeps two tins.')).toBe(false);
  });

  it('ignores a "Next card" that is not a card code', () => {
    expect(parseCard({ ...V2, exercise: V2.exercise.replace('pb-prc-02.', 'the pricing one') }).close.nextCard).toBe('');
  });

  it('old free-text cards fall back to the plain text, unchanged', () => {
    const old = { title: 'Setem praes', problem_signs: 'Salem lus; no mani for baem samting', what_to_say: 'Iumi ademap kost.', exercise: 'Kaontem kost.' };
    expect(parseCard(old)).toEqual({ v2: false, plain: { problem_signs: old.problem_signs, what_to_say: old.what_to_say, exercise: old.exercise } });
  });

  it('half-converted cards also fall back: text before the first label, a missing step, or a label in the wrong column', () => {
    expect(parseCard({ ...V2, problem_signs: `Intro line\n${V2.problem_signs}` }).v2).toBe(false);
    expect(parseCard({ ...V2, exercise: 'Needs: pen\nThey commit to: x' }).v2).toBe(false);
    expect(parseCard({ ...V2, what_to_say: 'Needs: pen\nSay: hi' }).v2).toBe(false);
    expect(parseCard({}).v2).toBe(false);
  });
});

describe('card-format: the commitment note and search text', () => {
  it('builds "Card <code>. Commitment: … Next visit check: …." without doubled full stops', () => {
    expect(commitmentNote('PB-PRC-01', parseCard(V2)))
      .toBe('Card PB-PRC-01. Commitment: Cost one more product. Next visit check: Ask to see the list.');
  });
  it('an old-shape card leaves the commitment for the agent to write', () => {
    expect(commitmentNote('T-PRICE', parseCard({ problem_signs: 'x', what_to_say: 'y', exercise: 'z' }))).toBe('Card T-PRICE. Commitment:');
  });
  it('stripLabels keeps the words and drops the labels', () => {
    expect(stripLabels("Say: Add it up.\nNext visit, check: The list\nNext card: PB-PRC-02")).toBe('Add it up.\nThe list\nPB-PRC-02');
  });
});

describe('the 30 v2 cards (db/seed/playbook-cards-v2.js)', () => {
  const codes = new Set(CARDS.map((c) => c.code));

  it('24 existing codes plus PB-VIS-01..04 and PB-GRP-01..02, each in English and Pijin', () => {
    expect(CARDS).toHaveLength(30);
    expect(codes.size).toBe(30);
    expect(NEW_CODES.every((c) => codes.has(c))).toBe(true);
    const old = fs.readFileSync(new URL('../db/seed/playbook_cards.sql', import.meta.url), 'utf8');
    for (const c of CARDS) {
      expect(Object.keys(c.texts).sort(), c.code).toEqual(['en', 'pis']);
      expect(c.code.length).toBeLessThanOrEqual(10);
      expect(c.topic.length).toBeLessThanOrEqual(20);
      expect(old).toContain(`'${c.code}'`);
    }
  });

  it('every text parses as v2, with questions, steps, a commitment, a check and a next card that exists', () => {
    for (const c of CARDS) {
      for (const [lang, t] of Object.entries(c.texts)) {
        const p = parseCard(t);
        const where = `${c.code} ${lang}`;
        expect(p.v2, where).toBe(true);
        expect(p.look.ask.length, where).toBeGreaterThan(0);
        expect(p.doIt.steps.length, where).toBeGreaterThan(1);
        expect(p.doIt.needs.length, where).toBeGreaterThan(0);
        expect(p.close.commit && p.close.nextCheck, where).toBeTruthy();
        expect(codes.has(p.close.nextCard), where).toBe(true);
        expect(p.close.nextCard, where).not.toBe(c.code);
        expect(p.say.example, `${where}: placeholder example stays hidden`).toBe('');
        expect(t.title.length, where).toBeLessThanOrEqual(100);
      }
    }
  });

  it('English titles are clean; every Pijin title ends "(DRAFT, needs SRCA review.)"', () => {
    for (const c of CARDS) {
      expect(c.texts.en.title).not.toContain('DRAFT');
      expect(c.texts.pis.title.endsWith(`(${DRAFT_MARKER})`), c.code).toBe(true);
    }
  });

  it('the labels don\'t make every card match: "check" finds nothing, a code finds its card', () => {
    const cards = CARDS.map((c, i) => ({ card_id: i + 1, card_code: c.code, topic: c.topic, sort_order: c.sort, texts: c.texts }));
    // A card whose only "check", "needs", "next" words are its labels.
    const labelsOnly = { card_id: 99, card_code: 'T-LBL', topic: 'stock', texts: { en: { title: 'Shelves',
      problem_signs: "You'll see: Dusty shelves.\nAsk first:\nWhy?", what_to_say: 'Say: Clean them.\nCheck: Clean?',
      exercise: 'Needs: cloth\nDo it together now:\n1. Wipe.\n2. Dry.\nThey commit to: Wipe weekly.\nNext visit, check: Shelves\nNext card: PB-STK-03' } } };
    expect(matchCards('next needs commit', [labelsOnly])).toEqual([]);
    expect(searchCards('commit', [labelsOnly])).toEqual([]);
    expect(searchCards('PB-VIS', cards).map((c) => c.card_code)).toEqual(['PB-VIS-01', 'PB-VIS-02', 'PB-VIS-03', 'PB-VIS-04']);
    expect(searchCards('pb-csh-01', cards).map((c) => c.card_code)).toEqual(['PB-CSH-01']);
    expect(matchCards('my bread price does not cover the flour cost', cards)[0].card_code).toBe('PB-PRC-01');
  });

  it('db/seed/playbook_cards.sql and playbook_cards_v2.sql are up to date (run node db/seed/build-playbook-sql.js)', () => {
    for (const [name, sql] of Object.entries(OUT)) {
      const checkedIn = fs.readFileSync(new URL(`../db/seed/${name}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
      expect(checkedIn, name).toBe(sql.replace(/\r\n/g, '\n'));
    }
  });
});

describe('Find the right card (diagnose.js)', () => {
  const codes = new Set(CARDS.map((c) => c.code));

  it('five questions, each in English and a Pijin draft, each pointing at a real card', () => {
    expect(QUESTIONS).toHaveLength(5);
    for (const q of QUESTIONS) {
      expect(q.en.endsWith('?')).toBe(true);
      expect(q.pis.endsWith('?')).toBe(true);
      expect(codes.has(q.card), q.card).toBe(true);
      expect(CARD_CODE_RE.test(q.card)).toBe(true);
    }
    expect(new Set(QUESTIONS.map((q) => q.card)).size).toBe(5);
  });

  it('walks the questions: "no" goes to the next one, the first "yes" opens that card, five "no"s end', () => {
    expect(diagnoseStep(1)).toEqual({ done: false, step: 1, total: 5, question: { text: QUESTIONS[0].en, card: 'PB-CSH-01' } });
    expect(diagnoseStep('3', 'pis').question.text).toBe(QUESTIONS[2].pis);
    expect(nextAfter(1, 'no')).toEqual({ step: 2 });
    expect(nextAfter(2, 'yes')).toEqual({ card: 'PB-REC-01' });
    expect(nextAfter(5, 'no')).toEqual({ done: true });
    for (const bad of [0, 6, 'done', undefined, '1.5']) expect(diagnoseStep(bad).done, String(bad)).toBe(true);

    // Answer no, no, yes: the third question's card.
    let at = { step: 1 };
    const answers = ['no', 'no', 'yes'];
    for (const a of answers) at = nextAfter(at.step, a);
    expect(at).toEqual({ card: 'PB-PRC-01' });
  });
});
