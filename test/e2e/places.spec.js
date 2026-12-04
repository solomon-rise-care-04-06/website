// /admin/places in a real browser: an editor adds a project through the
// form, finds it in the list and in the Field work menu, then archives it.
// With PLACES_SHOT_DIR set it also saves the list and an edit page at 360
// and 1280 px (docs/quality/places-*.png in the PR).
const path = require('path');
const { Client } = require('pg');
const { test, expect } = require('@playwright/test');
const { createStaffSession } = require('../helpers/staff-session');

const SHOTS = process.env.PLACES_SHOT_DIR;
let db;
test.beforeAll(async () => { db = new Client({ connectionString: process.env.DATABASE_URL_TEST }); await db.connect(); });
test.afterAll(async () => {
  await db.query(`DELETE FROM project WHERE name LIKE 'E2E Places %'`);
  await db.end();
});

const signIn = async (context, email, role) => {
  const { rows: [u] } = await db.query('SELECT user_id FROM app_user WHERE email = $1', [email]);
  const s = await createStaffSession(db, { id: u.user_id, role }, 'e2e-only-secret');
  await context.addCookies([{ name: s.name, value: encodeURIComponent(s.value), domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);
};
const shoot = async (page, name) => {
  if (!SHOTS) return;
  await page.evaluate(() => document.fonts.ready);
  const width = page.viewportSize().width;
  const sw = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(sw, `${name} at ${width}px scrolls sideways`).toBeLessThanOrEqual(width);
  await page.screenshot({ path: path.join(SHOTS, `places-${name}-${width}.png`), fullPage: true });
};

test('an editor adds a project, sees it listed and in the menu, then archives it', async ({ page, context }) => {
  await signIn(context, 'editor@example.org', 'editor');
  const name = `E2E Places Garden ${Date.now()}`;
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/admin');
  const nav = page.getByRole('navigation', { name: 'Staff navigation' }).first();
  await nav.locator('summary', { hasText: 'Field work' }).click();
  await nav.getByRole('link', { name: 'Projects & businesses' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Projects & businesses' })).toBeVisible();

  await page.getByRole('link', { name: 'Add a project' }).click();
  await page.getByLabel('Name').fill(name);
  await page.getByLabel('Pillar').selectOption({ index: 1 });
  await page.getByLabel('Province').selectOption({ label: 'Honiara' });
  await page.getByLabel('Latitude').fill('48.85');           // Paris: refused
  await page.getByLabel('Longitude').fill('2.35');
  await page.getByRole('button', { name: 'Add project' }).click();
  await expect(page.getByText('Latitude must be a number between -12.5 and -5 (inside Solomon Islands).')).toBeVisible();
  await expect(page.getByLabel('Latitude')).toHaveAttribute('aria-invalid', 'true');
  await page.getByLabel('Latitude').fill('-9.43');
  await page.getByLabel('Longitude').fill('159.95');
  await page.getByLabel('Summary').fill('A school vegetable garden.');
  await page.getByRole('button', { name: 'Add project' }).click();
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
  await expect(page.getByRole('status')).toContainText('Phones get it at their next sync.');
  await shoot(page, 'project');

  await page.getByRole('link', { name: 'All projects & businesses' }).click();
  await expect(page.getByRole('link', { name })).toBeVisible();
  await shoot(page, 'list');

  await page.getByRole('link', { name }).click();
  await page.getByRole('button', { name: 'Archive this project' }).click();
  await expect(page.getByRole('status')).toContainText('Archived');
  await expect(page.getByRole('button', { name: 'Archive this project' })).toHaveCount(0);

  if (SHOTS) {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.goto('/admin/places');
    await shoot(page, 'list');
    const { rows: [biz] } = await db.query(`SELECT business_id FROM business WHERE slug = 'test-bakery'`);
    await page.goto(`/admin/places/business/${biz.business_id}`);
    await shoot(page, 'business');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/admin/places/business/${biz.business_id}`);
    await shoot(page, 'business');
  }
});
