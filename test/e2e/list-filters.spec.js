// Search and filters on /admin/review and /admin/projects (lib/list-filters.js):
// apply a filter, the count (aria-live) changes and the URL holds the filter,
// Back returns to the unfiltered list, Clear filters empties it. Labelled
// controls, 44px targets, axe. SHOT_DIR=<dir> saves 360 and 1280 pictures.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');
const { test, expect } = require('@playwright/test');
const AxeBuilder = require('@axe-core/playwright').default;
const { createStaffSession } = require('../helpers/staff-session');

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const TAG = crypto.randomUUID().slice(0, 8);
const SHOT_DIR = process.env.SHOT_DIR;
const ids = { entries: [] };
let db;

test.beforeAll(async () => {
  db = new Client({ connectionString: process.env.DATABASE_URL_TEST });
  await db.connect();
  ids.admin = (await db.query(`INSERT INTO app_user (email, full_name, role) VALUES ($1, 'LF E2E Admin', 'admin') RETURNING user_id`,
    [`lf-e2e-${TAG}@example.org`])).rows[0].user_id;
  const pillar = (await db.query(`SELECT pillar_id FROM pillar ORDER BY sort_order LIMIT 1`)).rows[0].pillar_id;
  ids.project = (await db.query(`INSERT INTO project (name, slug, pillar_id, status) VALUES ($1, $2, $3, 'active') RETURNING project_id`,
    [`Filtertest Clinic ${TAG}`, `filtertest-clinic-${TAG}`, pillar])).rows[0].project_id;
  for (const [type, note] of [['visit', 'roof'], ['story', 'nurse']]) {
    const id = crypto.randomUUID();
    await db.query(`INSERT INTO field_entry (entry_id, project_id, entry_type, entry_date, note, recorded_by, recorded_at)
                    VALUES ($1, $2, $3, '2026-11-02', $4, $5, now())`, [id, ids.project, type, `${note} ${TAG}`, ids.admin]);
    ids.entries.push(id);
  }
});

test.afterAll(async () => {
  await db.query(`DELETE FROM field_entry WHERE entry_id = ANY($1::uuid[])`, [ids.entries]);
  await db.query(`DELETE FROM project WHERE project_id = $1`, [ids.project]);
  await db.query(`DELETE FROM "session" WHERE sess->'user'->>'email' = $1`, [`lf-e2e-${TAG}@example.org`]);
  await db.query(`DELETE FROM app_user WHERE user_id = $1`, [ids.admin]);
  await db.end();
});

async function signIn(context) {
  const s = await createStaffSession(db, { id: ids.admin, role: 'admin' }, 'e2e-only-secret');
  await context.addCookies([{ name: s.name, value: encodeURIComponent(s.value), domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);
}
const axe = async (page) => (await new AxeBuilder({ page }).withTags(AXE_TAGS)
  .exclude('[aria-label="Staff navigation"]').analyze())
  .violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
async function tallEnough(page) {
  const form = page.getByRole('search');
  for (const el of await form.locator('input:not([type=hidden]), select, button, a').all()) {
    const box = await el.boundingBox();
    expect(box.height, await el.evaluate((n) => n.outerHTML.slice(0, 80))).toBeGreaterThanOrEqual(44);
  }
}
async function shots(page, name) {
  if (!SHOT_DIR) return;
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  for (const width of [360, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.screenshot({ path: path.join(SHOT_DIR, `${name}-${width}.png`), fullPage: true });
  }
}

test.use({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false });

test('review list: search + entry type, count, back, clear', async ({ page, context }) => {
  await signIn(context);
  await page.goto('/admin/review');
  const count = page.locator('[aria-live="polite"]').filter({ hasText: /pending/ });
  await expect(count).toHaveAttribute('role', 'status');
  await expect(page.getByRole('link', { name: 'Clear filters' })).toHaveCount(0);

  await page.getByLabel('Search place or note').fill(TAG);
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect(count).toHaveText('2 pending entries match');
  await page.getByLabel('Entry type').selectOption({ label: 'Story' });
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/review\\?status=pending&q=${TAG}&project=&pillar=&type=story&from=&to=$`));
  await expect(count).toHaveText('1 pending entry matches');
  await expect(page.getByRole('rowheader', { name: new RegExp(`Filtertest Clinic ${TAG}`) })).toHaveCount(1);
  await expect(page.getByLabel('Entry type')).toHaveValue('story');
  const [applyButton, clearButton] = await Promise.all([
    page.getByRole('button', { name: 'Apply filters' }).boundingBox(),
    page.getByRole('link', { name: 'Clear filters' }).boundingBox(),
  ]);
  expect(applyButton.y).toBeCloseTo(clearButton.y, 0);
  expect(applyButton.height).toBeCloseTo(clearButton.height, 0);
  await tallEnough(page);
  expect(await axe(page)).toEqual([]);
  await shots(page, 'list-filters-review');

  await page.goBack();
  await expect(count).toHaveText('2 pending entries match');
  await page.reload();
  await expect(count).toHaveText('2 pending entries match');

  await page.getByRole('link', { name: 'Clear filters' }).click();
  await expect(page).toHaveURL(/\/admin\/review\?status=pending$/);
  await expect(count).not.toContainText('match');
  await expect(page.getByLabel('Search place or note')).toHaveValue('');

  await page.getByLabel('Search place or note').fill(`${TAG}-nothing`);
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect(page.getByText('No pending entries match these filters.')).toBeVisible();
});

test('open projects: search by name and status, count, clear', async ({ page, context }) => {
  await signIn(context);
  await page.goto('/admin/projects');
  const count = page.locator('[aria-live="polite"]').filter({ hasText: /item/ });
  await page.getByLabel('Search by name').fill(`Filtertest Clinic ${TAG}`);
  await page.getByLabel('Status').selectOption('active');
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect(count).toHaveText('1 item matches');
  await expect(page.getByRole('rowheader', { name: new RegExp(`Filtertest Clinic ${TAG}`) })).toBeVisible();
  await tallEnough(page);
  expect(await axe(page)).toEqual([]);
  await shots(page, 'list-filters-projects');

  await page.getByLabel('Status').selectOption('funded');
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect(page.getByText('Nothing matches these filters.')).toBeVisible();
  await page.getByRole('link', { name: 'Clear filters' }).click();
  await expect(page).toHaveURL(/\/admin\/projects$/);
  await expect(count).not.toContainText('match');
});
