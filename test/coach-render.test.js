// The Coach screens in a real DOM: Coach home, one card (v2 layout and the
// old free-text shape), "Find the right card" and "Record the commitment".
//
// Also the regression test for the old rendering bug: lists filled with the
// browser's own replaceChildren(), which doesn't flatten arrays, showed
// "[object HTMLHeadingElement],..." instead of cards. The fix is ui.js
// fill().
//
// It drives Playwright's Chromium (already installed for the e2e specs; no
// new dependency, no server, no port): the real coach.js, card-format.js,
// diagnose.js, router.js, ui.js and coach-match.js are served from disk, and
// only the IndexedDB layer (db.js) is replaced by an in-memory stub.
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import playwright from '@playwright/test';

const { chromium } = playwright;
const require = createRequire(import.meta.url);
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
// localhost is a secure context, so crypto.randomUUID() works as on the phone.
// Every request is answered by page.route below; nothing listens on it.
const ORIGIN = 'http://localhost:9';

// Real v2 cards from the seed source, plus one card in the old free-text
// shape (it must still render). Shape as bootstrap sends them.
const { CARDS: V2 } = require('../db/seed/playbook-cards-v2.js');
const pick = ['PB-PRC-01', 'PB-PRC-02', 'PB-CSH-01', 'PB-REC-01', 'PB-STK-03'];
const CARDS = [
  ...V2.filter((c) => pick.includes(c.code)).map((c, i) => ({
    card_id: i + 1, card_code: c.code, topic: c.topic, sort_order: c.sort, is_active: true, texts: c.texts })),
  { card_id: 50, card_code: 'T-OLD', topic: 'pricing', sort_order: 99, is_active: true, texts: {
    en: { title: 'Old free-text card', problem_signs: 'Selling below cost', what_to_say: 'Add up every cost of one item.', exercise: 'Cost one loaf of bread' } } },
];
const BUSINESSES = [{ business_id: 5, project_id: 2, name: 'Test Bakery', status: 'operating' }];

const DB_STUB = `
const questions = new Map();
let settings = { playbook_lang: 'en' };
export const db = async () => ({
  getAllFromIndex: async (_store, _index, userId) => [...questions.values()].filter((q) => q.user_id === userId),
  put: async (_store, q) => { questions.set(q.question_id, q); },
  get: async (_store, id) => questions.get(id),
});
export const getSettings = async () => settings;
export const saveSettings = async (s) => { settings = { ...settings, ...s }; };
export const getRef = async (kind) => (kind === 'cards' ? ${JSON.stringify(CARDS)} : kind === 'businesses' ? ${JSON.stringify(BUSINESSES)} : []);
`;

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Coach test</title></head>
<body><main id="main" tabindex="-1"></main><div id="live"></div><div id="toast" hidden></div>
<script type="module">
  import { coachScreen } from '/field/js/coach.js';
  coachScreen({ user: { user_id: 7 } }).then(() => { document.body.dataset.ready = '1'; },
    (err) => { document.body.dataset.error = String(err && err.stack || err); });
</script></body></html>`;

describe('Coach screens in a real DOM', () => {
  let browser;
  let page;
  const errors = [];
  // Draw another Coach screen (the app's router does this on a hash change).
  // Call a function of a page module. The code goes to the page as a
  // string: Vite rewrites import() written in this file, even inside a
  // function that only runs in the browser.
  const call = (mod, fn, arg) => page.evaluate(
    `import('/field/js/${mod}').then((m) => m[${JSON.stringify(fn)}](${JSON.stringify(arg ?? null)}))`);
  const show = (fn, arg) => call('coach.js', fn, arg);
  const takePrefill = () => call('router.js', 'takeEntryPrefill');
  const setLang = (lang) => call('db.js', 'saveSettings', { playbook_lang: lang });

  beforeAll(async () => {
    browser = await chromium.launch();
    page = await browser.newPage({ viewport: { width: 360, height: 740 } });
    page.on('pageerror', (e) => errors.push(e.message));
    await page.route(`${ORIGIN}/**`, async (route) => {
      const { pathname } = new URL(route.request().url());
      if (pathname === '/') return route.fulfill({ contentType: 'text/html', body: PAGE });
      if (pathname === '/field/js/db.js') return route.fulfill({ contentType: 'text/javascript', body: DB_STUB });
      const file = path.join(ROOT, pathname);
      if (pathname.startsWith('/field/js/') && fs.existsSync(file)) {
        return route.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(file, 'utf8') });
      }
      return route.fulfill({ status: 404, body: '' });
    });
    await page.goto(`${ORIGIN}/`);
    await page.waitForFunction(() => document.body.dataset.ready || document.body.dataset.error, null, { timeout: 15000 });
    expect(await page.evaluate(() => document.body.dataset.error || null)).toBeNull();
  }, 60000);

  afterAll(async () => { await browser?.close(); });

  it('Coach home: Find the right card, quick wins, every card by topic with counts, never "[object …]"', async () => {
    // Typing in the search box redraws the list (the same code path as on open).
    await page.fill('#coach-search', 'price');
    await page.fill('#coach-search', '');
    const list = page.locator('#coach-playbook');
    const text = await list.innerText();
    expect(text).not.toContain('[object');
    expect(text).toContain('6 cards');
    expect(await list.getByRole('link', { name: 'Start the questions' }).getAttribute('href')).toBe('#/coach/find/1');
    // Quick wins: the ones on this phone, in the fixed order.
    expect(await page.locator('#quick-h + ul .coach-card-title').allInnerTexts()).toEqual([
      'Keep business and family money apart', 'Sell the oldest stock first', 'Price that covers every cost']);
    expect(await list.locator('h3').allInnerTexts()).toEqual(['Pricing (3)', 'Cash flow (1)', 'Records (1)', 'Stock (1)']);
    expect(await list.locator('a[href="#/coach/card/PB-CSH-01"]').first().innerText()).toContain('PB-CSH-01');
    // Online: no "No signal" bar.
    await expect.poll(() => page.locator('#coach-offline').isHidden()).toBe(true);

    // Search shows only matching cards, as links.
    await page.fill('#coach-search', 'tins');
    expect(await list.locator('.coach-card-title').allInnerTexts()).toEqual(['Keep business and family money apart']);
    await page.fill('#coach-search', 'pb-rec');
    expect(await list.locator('.coach-card-title').allInnerTexts()).toEqual(['Write down every sale']);
    await page.fill('#coach-search', '');
  });

  it('Pijin: draft badges on the list, English-only cards say so', async () => {
    await page.getByRole('button', { name: 'Pijin' }).click();
    const list = page.locator('#coach-playbook');
    await expect.poll(() => list.locator('.coach-draft').count()).toBeGreaterThan(0);
    expect(await list.innerText()).toContain('Seperetim mani blong bisnis an famili');
    expect(await list.innerText()).toContain('(no Pijin text yet)');
    await page.getByRole('button', { name: 'English' }).click();
  });

  it('"Cards that may help now" links to the matching cards after a question is saved', async () => {
    await page.fill('#coach-q', 'How do I set a price that covers every cost of my bread?');
    await page.getByRole('button', { name: 'Save question' }).click();
    const box = page.locator('#ask-result');
    await box.locator('h3').waitFor();
    expect(await box.innerText()).not.toContain('[object');
    expect(await box.locator('h3').innerText()).toBe('Cards that may help now');
    expect(await box.locator('.coach-card-title').allInnerTexts()).toContain('Price that covers every cost');
  });

  it('a v2 card shows the four numbered steps, the Ask first box, Needs chips and the Next card link', async () => {
    await show('coachCardScreen', { code: 'PB-PRC-01' });
    await expect.poll(() => page.locator('h1').innerText()).toBe('Price that covers every cost');
    expect(await page.locator('.coach-step h2').allInnerTexts()).toEqual([
      '1. Look, then ask', '2. Say it simply', '3. Do it together now', '4. Close with one step']);
    expect(await page.locator('.coach-ask li').allInnerTexts()).toEqual([
      'How did you choose this price?', 'What does it cost you to make one batch?', 'Is any money left after you restock?']);
    expect(await page.locator('.coach-needs li').allInnerTexts()).toEqual(['notebook', 'pen', 'calculator or phone']);
    expect(await page.locator('.coach-steps li').count()).toBe(4);
    // The placeholder local example is hidden.
    expect(await page.locator('.coach-example').count()).toBe(0);
    expect(await page.locator('main').innerText()).not.toContain('add one from a real SRCA visit');
    const next = page.getByRole('link', { name: 'Adding something for the business (PB-PRC-02)' });
    expect(await next.getAttribute('href')).toBe('#/coach/card/PB-PRC-02');
    await expect.poll(() => page.getByRole('button', { name: 'Record the commitment' }).isVisible()).toBe(true);
  });

  it('a card in the old free-text shape still shows its text', async () => {
    await show('coachCardScreen', { code: 'T-OLD' });
    await expect.poll(() => page.locator('h1').innerText()).toBe('Old free-text card');
    expect(await page.locator('.coach-step').count()).toBe(0);
    const t = await page.locator('main').innerText();
    for (const s of ['Signs', 'Selling below cost', 'What to say', 'Add up every cost of one item.', 'Exercise', 'Cost one loaf of bread']) expect(t).toContain(s);
    await show('coachCardScreen', { code: 'PB-NOPE-01' });
    await expect.poll(() => page.locator('h1').innerText()).toBe('Card not found');
  });

  it('"Record the commitment" opens New entry as a visit at the chosen business, with the note filled in', async () => {
    await show('coachCardScreen', { code: 'PB-CSH-01' });
    await expect.poll(() => page.locator('h1').innerText()).toBe('Keep business and family money apart');
    await page.getByLabel('Business you’re visiting (optional)').selectOption({ label: 'Test Bakery' });
    await page.getByRole('button', { name: 'Record the commitment' }).click();
    expect(await page.evaluate(() => location.hash)).toBe('#/new');
    const prefill = await takePrefill();
    expect(prefill).toEqual({
      entry_type: 'visit', business_id: 5,
      note: 'Card PB-CSH-01. Commitment: Use the two tins every day until the next visit. Next visit check: Ask how the week went and whether the family amount was enough.',
    });
    // Taken once: the next New entry starts blank.
    expect(await takePrefill()).toBeNull();

    // The business stays picked for the next card in this visit; the note
    // is English even with Pijin on screen.
    await setLang('pis');
    await show('coachCardScreen', { code: 'PB-REC-01' });
    await expect.poll(() => page.locator('h1').innerText()).toBe('Raetem evri sel');
    expect(await page.getByLabel('Business you’re visiting (optional)').inputValue()).toBe('5');
    await page.getByRole('button', { name: 'Record the commitment' }).click();
    const p2 = await takePrefill();
    expect(p2.note).toBe('Card PB-REC-01. Commitment: Write every sale for seven days and add up each day. Next visit check: Look at the week\'s pages and find the best day and the best product.');
    await setLang('en');
  });

  it('Find the right card: one question per screen, progress, the card a "yes" opens, and the end screen', async () => {
    await show('diagnoseScreen', { step: '1' });
    await expect.poll(() => page.locator('h1').innerText()).toBe('Find the right card');
    expect(await page.locator('#find-progress-label').innerText()).toBe('Question 1 of 5');
    expect(await page.locator('progress').evaluate((p) => [p.value, p.max])).toEqual([1, 5]);
    expect(await page.locator('#find-q').innerText()).toContain('family money');
    expect(await page.getByRole('link', { name: 'Keep business and family money apart, PB-CSH-01' }).getAttribute('href')).toBe('#/coach/card/PB-CSH-01');
    expect(await page.getByRole('link', { name: 'Yes', exact: true }).getAttribute('href')).toBe('#/coach/card/PB-CSH-01');
    expect(await page.getByRole('link', { name: 'No', exact: true }).getAttribute('href')).toBe('#/coach/find/2');

    await show('diagnoseScreen', { step: '5' });
    await expect.poll(() => page.locator('#find-progress-label').innerText()).toBe('Question 5 of 5');
    // PB-CUS-02 isn't on this phone: the question says so instead of a dead link.
    expect(await page.locator('main').innerText()).toContain('PB-CUS-02 (not on this phone yet)');
    expect(await page.getByRole('link', { name: 'No', exact: true }).getAttribute('href')).toBe('#/coach/find/done');

    await show('diagnoseScreen', { step: 'done' });
    await expect.poll(() => page.locator('main').innerText()).toContain('Search the playbook or ask the Coach when you have signal.');
    expect(await page.locator('main').innerText()).not.toContain('[object');
    expect(errors).toEqual([]);
  });
});
