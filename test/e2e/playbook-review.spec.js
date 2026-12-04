// /admin/playbook as a table plus a card page: filter the list, open a card
// by its ID link, approve it, land on the next waiting card with the same
// filters, Back to list keeps them. Placeholder warning. axe on both pages.
const crypto = require('crypto');
const { Client } = require('pg');
const { test, expect } = require('@playwright/test');
const AxeBuilder = require('@axe-core/playwright').default;
const { createStaffSession } = require('../helpers/staff-session');

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const TAG = crypto.randomUUID().slice(0, 6);
const DRAFT = ' (DRAFT, needs SRCA review.)';
const ids = { cards: [] };
let db;

test.beforeAll(async () => {
  db = new Client({ connectionString: process.env.DATABASE_URL_TEST });
  await db.connect();
  ids.editor = (await db.query(`INSERT INTO app_user (email, full_name, role) VALUES ($1, 'PB Editor', 'editor') RETURNING user_id`,
    [`pb-${TAG}@example.org`])).rows[0].user_id;
  // Two waiting cards that share a search word, in playbook order.
  for (const [n, extra] of [[1, ' [add one from a real SRCA visit]'], [2, '']]) {
    const id = (await db.query(`INSERT INTO playbook_card (card_code, topic, sort_order) VALUES ($1, 'pricing', $2) RETURNING card_id`,
      [`PBT${TAG}${n}`.slice(0, 10), 990 + n])).rows[0].card_id;
    await db.query(`INSERT INTO playbook_card_text (card_id, lang, title, problem_signs, what_to_say, exercise) VALUES
      ($1, 'en', $2, 'Signs', 'Say', 'Do'), ($1, 'pis', $3, 'Saen', $4, 'Duim')`,
      [id, `Zebrafind ${TAG} ${n}`, `Zebrafind pis ${n}${DRAFT}`, `Talem${extra}`]);
    ids.cards.push(id);
  }
  ids.codes = (await db.query(`SELECT card_code FROM playbook_card WHERE card_id = ANY($1) ORDER BY sort_order`, [ids.cards])).rows.map((r) => r.card_code);
});

test.afterAll(async () => {
  await db.query(`DELETE FROM playbook_card WHERE card_id = ANY($1)`, [ids.cards]);
  await db.query(`DELETE FROM audit_log WHERE user_id = $1`, [ids.editor]);
  await db.query(`DELETE FROM "session" WHERE sess->'user'->>'email' = $1`, [`pb-${TAG}@example.org`]);
  await db.query(`DELETE FROM app_user WHERE user_id = $1`, [ids.editor]);
  await db.end();
});

const axe = async (page) => (await new AxeBuilder({ page }).withTags(AXE_TAGS)
  .exclude('[aria-label="Staff navigation"]').analyze())
  .violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);

test.use({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false });

test('filter, open, approve, next waiting card, back to list', async ({ page, context }) => {
  const s = await createStaffSession(db, { id: ids.editor, role: 'editor' }, 'e2e-only-secret');
  await context.addCookies([{ name: s.name, value: encodeURIComponent(s.value), domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);

  await page.goto('/admin/playbook');
  await expect(page.getByLabel('Status')).toHaveValue('waiting');
  await page.getByLabel('Search ID, titles or card text').fill(`Zebrafind ${TAG}`);
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect(page).toHaveURL(new RegExp(`q=Zebrafind\\+${TAG}`));
  await expect(page.locator('#cards-count')).toHaveText(/^Showing 2 of \d+ cards$/);
  await expect(page.locator('#cards-count')).toHaveAttribute('aria-live', 'polite');
  expect(await axe(page)).toEqual([]);

  await page.getByRole('link', { name: ids.codes[0], exact: true }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText(ids.codes[0]);
  await expect(page.getByText('This card still has placeholder text')).toBeVisible();
  expect(await axe(page)).toEqual([]);
  await page.getByRole('button', { name: `Approve Pijin text of ${ids.codes[0]}` }).click();

  // Next waiting card with the same filters.
  await expect(page).toHaveURL(new RegExp(`/admin/playbook/${ids.cards[1]}\\?status=waiting&q=Zebrafind\\+${TAG}$`));
  await expect(page.getByRole('status')).toContainText(`Approved the Pijin text of ${ids.codes[0]}`);
  await expect(page.getByText('This card still has placeholder text')).toHaveCount(0);
  expect((await db.query(`SELECT title FROM playbook_card_text WHERE card_id = $1 AND lang = 'pis'`, [ids.cards[0]])).rows[0].title)
    .toBe('Zebrafind pis 1');

  await page.getByRole('link', { name: 'Back to list' }).click();
  await expect(page.getByLabel('Search ID, titles or card text')).toHaveValue(`Zebrafind ${TAG}`);
  await expect(page.locator('#cards-count')).toHaveText(/^Showing 1 of \d+ cards$/);

  // The last one: approve goes back to the (now empty) filtered list.
  await page.getByRole('link', { name: ids.codes[1], exact: true }).click();
  await page.getByRole('button', { name: `Approve Pijin text of ${ids.codes[1]}` }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/playbook\\?status=waiting&q=Zebrafind\\+${TAG}$`));
  await expect(page.getByText('No cards match these filters.')).toBeVisible();
  await page.getByRole('link', { name: 'Clear filters' }).click();
  await expect(page).toHaveURL(/\/admin\/playbook$/);
});
