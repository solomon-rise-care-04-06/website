// Coach cards v2 on the phone, offline, start to finish:
//   Coach home with no signal -> Find the right card -> answer -> the card
//   -> Record the commitment -> the visit form, pre-filled -> save it.
// Then back online, the visit reaches the server with the note.
// Screenshots at 360x740 (the target phone) go to SHOT_DIR, e.g.
//   SHOT_DIR=docs/screenshots/coach-cards-v2 npx playwright test coach-cards
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');
const { test, expect } = require('@playwright/test');

const OUT = process.env.SHOT_DIR || path.join('test-results', 'screenshots');
const SEED = fs.readFileSync(path.join(__dirname, '..', '..', 'db', 'seed', 'playbook_cards.sql'), 'utf8');
const NOTE = 'Card PB-REC-01. Commitment: Write every sale for seven days and add up each day. Next visit check: Look at the week\'s pages and find the best day and the best product.';
let db;

test.use({ viewport: { width: 360, height: 740 }, deviceScaleFactor: 1 });

// Budget checks on the screen shown: nothing wider than the 360px phone,
// and every link and button in it at least 48px tall and wide.
async function fitsPhone(page, name) {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(wide, `${name}: page width`).toBeLessThanOrEqual(360);
  const small = await page.locator('main a, main button, main select, main input, main textarea').evaluateAll((els) => els
    .filter((el) => el.offsetParent !== null)
    .map((el) => ({ el, r: el.getBoundingClientRect() }))
    .filter(({ r }) => r.height < 48 || r.width < 48)
    .map(({ el, r }) => `${el.tagName} "${(el.textContent || el.id).trim().slice(0, 40)}" ${Math.round(r.width)}x${Math.round(r.height)}`));
  expect(small, `${name}: targets under 48px`).toEqual([]);
}

test.beforeAll(async () => {
  db = new Client({ connectionString: process.env.DATABASE_URL_TEST });
  await db.connect();
  await db.query(SEED); // the 30 v2 cards, as a fresh database gets them
});
test.afterAll(async () => {
  await db.query(`DELETE FROM coach_question_card WHERE card_id IN (SELECT card_id FROM playbook_card WHERE card_code LIKE 'PB-%')`);
  await db.query(`DELETE FROM playbook_card WHERE card_code LIKE 'PB-%'`);
  await db.end();
});

test('offline: Find the right card -> card -> Record the commitment -> save the visit', async ({ page, context }) => {
  fs.mkdirSync(OUT, { recursive: true });
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: -9.4319, longitude: 159.9556, accuracy: 12 });

  // Sign in with signal: the cards download in the first sync.
  await page.goto('/field/');
  await page.getByLabel('Email').fill('agent@example.org');
  await page.getByLabel('Password').fill('test-only-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByLabel('Choose a 4-number PIN').fill('1470');
  await page.getByLabel('Type the PIN again').fill('1470');
  await page.getByRole('button', { name: 'Set PIN' }).click();
  await expect(page.locator('#sync-banner-text')).toHaveText('All synced');
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);

  // ---------- no signal from here ----------
  await context.setOffline(true);
  await page.locator('#tabs a[data-tab=coach]').click();
  await expect(page.getByRole('heading', { name: 'Coach', level: 1 })).toBeVisible();
  // 30 v2 cards + the test database's own old-shape card.
  await expect(page.getByRole('status').filter({ hasText: 'No signal.' })).toHaveText('No signal. All 31 cards work offline.');
  await expect(page.getByRole('heading', { name: 'First visit: quick wins' })).toBeVisible();
  await expect(page.locator('#quick-h + ul .coach-card-title')).toHaveText([
    'Keep business and family money apart', 'Sell the oldest stock first', 'Keep customers coming back', 'Price that covers every cost']);
  await expect(page.getByRole('heading', { name: 'Visit flow (4)', level: 3 })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Group sessions (2)', level: 3 })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(OUT, 'coach-1-home.png') });
  await fitsPhone(page, 'Coach home');

  // ---------- Find the right card: no, then yes ----------
  await page.getByRole('link', { name: 'Start the questions' }).click();
  await expect(page.getByText('Question 1 of 5')).toBeVisible();
  await page.getByRole('link', { name: 'No', exact: true }).click();
  await expect(page.getByText('Question 2 of 5')).toBeVisible();
  await expect(page.locator('#find-q')).toHaveText('Are sales kept only in the owner’s head, with nothing written down?');
  await expect(page.getByText('If yes, this visit uses: Write down every sale, PB-REC-01')).toBeVisible();
  await page.screenshot({ path: path.join(OUT, 'coach-2-question.png') });
  await fitsPhone(page, 'Find the right card');
  await page.getByRole('link', { name: 'Yes', exact: true }).click();

  // ---------- the card ----------
  await expect(page.getByRole('heading', { name: 'Write down every sale', level: 1 })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2 })).toHaveText(['1. Look, then ask', '2. Say it simply', '3. Do it together now', '4. Close with one step']);
  await expect(page.locator('.coach-ask li')).toHaveText(['How much did you sell yesterday?', 'Which day of the week is your best?']);
  await page.getByLabel('Business you’re visiting (optional)').selectOption({ label: 'Test Bakery' });
  const record = page.getByRole('button', { name: 'Record the commitment' });
  // Pinned: in view at the bottom while the card is scrolled to the top.
  await expect(record).toBeInViewport();
  await page.screenshot({ path: path.join(OUT, 'coach-3-card.png') });
  await page.screenshot({ path: path.join(OUT, 'coach-3-card-full.png'), fullPage: true });
  await fitsPhone(page, 'card');
  await record.click();

  // ---------- the visit, pre-filled ----------
  await expect(page.getByRole('heading', { name: 'New entry', level: 1 })).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Visit' })).toBeChecked();
  await expect(page.locator('#f-place-value')).toHaveValue(/^b:\d+$/);
  // The combobox shows the business by name, not a blank box.
  await expect(page.getByRole('combobox', { name: 'Project or business' })).toHaveValue('Test Bakery (Test Market Vendors)');
  await expect(page.locator('#f-place-summary')).toContainText('Test Bakery');
  await expect(page.locator('#f-note')).toHaveValue(NOTE);
  await page.locator('#f-note').scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(OUT, 'coach-4-visit-prefilled.png') });
  // The agent can change it before saving.
  await page.locator('#f-note').fill(`${NOTE} Owner already has a notebook.`);
  await page.getByRole('button', { name: 'Save on this phone' }).click();
  await expect(page.getByRole('heading', { name: 'Saved on this phone' })).toBeVisible();

  // ---------- signal again: the visit reaches the server ----------
  await context.setOffline(false);
  await page.getByRole('link', { name: 'Done' }).click();
  await expect(page.locator('#sync-banner-text')).toHaveText('All synced', { timeout: 20_000 });
  const { rows } = await db.query(
    `SELECT e.entry_type, b.name AS business, e.note FROM field_entry e JOIN business b ON b.business_id = e.business_id
      WHERE e.note LIKE 'Card PB-REC-01.%' AND e.recorded_by = (SELECT user_id FROM app_user WHERE email = 'agent@example.org')`);
  expect(rows).toEqual([{ entry_type: 'visit', business: 'Test Bakery', note: `${NOTE} Owner already has a notebook.` }]);
});
