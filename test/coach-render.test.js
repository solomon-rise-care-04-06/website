// Regression test for the Coach rendering bug: the playbook list and the
// "Cards that may help now" box were filled with the browser's own
// replaceChildren(), which doesn't flatten arrays, so the screen showed
// "[object HTMLHeadingElement],[object HTMLDetailsElement]" instead of cards.
// The fix is ui.js fill(). This only reproduces in a real DOM, so the test
// drives Playwright's Chromium (already installed for the e2e specs; no new
// dependency, no server, no port): the real coach.js, ui.js and
// coach-match.js are served from disk, and only the IndexedDB layer (db.js)
// is replaced by an in-memory stub.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import playwright from '@playwright/test';

const { chromium } = playwright;
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
// localhost is a secure context, so crypto.randomUUID() works as on the phone.
// Every request is answered by page.route below; nothing listens on it.
const ORIGIN = 'http://localhost:9';

// Cards in the shape bootstrap sends (texts nested per language), in two
// topics so the list has nested arrays: topics -> [heading, cards].
const CARDS = [
  { card_id: 1, card_code: 'PB-PRC-01', topic: 'pricing', sort_order: 1, is_active: true, texts: {
    en: { title: 'Price that covers every cost', problem_signs: 'Selling below cost', what_to_say: 'Add up every cost of one item, then add your profit.', exercise: 'Cost one loaf of bread' },
    pis: { title: 'Praes wea kavarem evri kost (DRAFT, needs SRCA review.)', problem_signs: 'Salem andanit long kost', what_to_say: 'Kaontem evri kost', exercise: 'Kaontem kost blong wan bred' } } },
  { card_id: 2, card_code: 'PB-PRC-02', topic: 'pricing', sort_order: 2, is_active: true, texts: {
    en: { title: 'Raising prices without losing customers', problem_signs: 'Costs went up but price did not', what_to_say: 'Raise the price a little and explain why.', exercise: 'Plan a price change' } } },
  { card_id: 3, card_code: 'PB-CSH-01', topic: 'cash_flow', sort_order: 1, is_active: true, texts: {
    en: { title: 'Keep business cash apart', problem_signs: 'Mixing home and shop money', what_to_say: 'Use two tins: one for the shop, one for home.', exercise: 'Count both tins each evening' } } },
];

const DB_STUB = `
const questions = new Map();
export const db = async () => ({
  getAllFromIndex: async (_store, _index, userId) => [...questions.values()].filter((q) => q.user_id === userId),
  put: async (_store, q) => { questions.set(q.question_id, q); },
  get: async (_store, id) => questions.get(id),
});
export const getSettings = async () => ({ playbook_lang: 'en' });
export const saveSettings = async () => {};
export const getRef = async (kind) => (kind === 'cards' ? ${JSON.stringify(CARDS)} : []);
`;

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Coach test</title></head>
<body><main id="main" tabindex="-1"></main><div id="live"></div><div id="toast" hidden></div>
<script type="module">
  import { coachScreen } from '/field/js/coach.js';
  coachScreen({ user: { user_id: 7 } }).then(() => { document.body.dataset.ready = '1'; },
    (err) => { document.body.dataset.error = String(err && err.stack || err); });
</script></body></html>`;

describe('Coach screen renders real cards (fill() regression)', () => {
  let browser;
  let page;
  const errors = [];

  beforeAll(async () => {
    browser = await chromium.launch();
    page = await browser.newPage();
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

  it('the playbook list shows every card title under its topic, never "[object …]"', async () => {
    // Typing in the search box redraws the list (the same code path as on open).
    await page.fill('input[type="search"]', 'price');
    await page.fill('input[type="search"]', '');
    const list = page.locator('#coach-playbook');
    const text = await list.innerText();
    expect(text).not.toContain('[object');
    expect(await list.locator('h3').allInnerTexts()).toEqual(['Pricing', 'Cash flow']);
    expect(await list.locator('.coach-card-title').allInnerTexts()).toEqual([
      'Price that covers every cost', 'Raising prices without losing customers', 'Keep business cash apart',
    ]);
    expect(await list.locator('details.coach-card').count()).toBe(3);
    expect(text).toContain('3 cards');

    // A search that finds one card still renders a real card element.
    await page.fill('input[type="search"]', 'tins');
    expect(await list.locator('.coach-card-title').allInnerTexts()).toEqual(['Keep business cash apart']);
    expect(await list.innerText()).not.toContain('[object');
  });

  it('"Cards that may help now" shows the matching cards after a question is saved', async () => {
    await page.fill('#coach-q', 'How do I set a price that covers every cost of my bread?');
    await page.click('button[type="submit"]');
    const box = page.locator('#ask-result');
    await box.locator('h3').waitFor();
    const text = await box.innerText();
    expect(text).not.toContain('[object');
    expect(text).toContain('Question saved');
    expect(await box.locator('h3').innerText()).toBe('Cards that may help now');
    const titles = await box.locator('.coach-card-title').allInnerTexts();
    expect(titles.length).toBeGreaterThan(0);
    expect(titles).toContain('Price that covers every cost');
    for (const t of titles) expect(CARDS.map((c) => c.texts.en.title)).toContain(t);
    expect(errors).toEqual([]);
  });
});
