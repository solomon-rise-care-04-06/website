// Site content through its real forms, as an editor: change a business
// profile's "what it does" line as a draft (the public Businesses & Projects page
// still shows the old text), publish it (the public page shows the new text),
// then restore the old version as a draft (the public page is unchanged until
// it's published again). Each step is checked in the database too.
const { Client } = require('pg');
const { test, expect } = require('@playwright/test');
const { createStaffSession } = require('../helpers/staff-session');

test.use({ viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: false });

const STAMP = Date.now();
const NAME = `Content E2E Bakery ${STAMP}`;
const OLD = 'Bakes bread for the market.';
const NEW = 'Bakes bread and coconut buns for schools and the market.';
let db;
const made = {};

test.beforeAll(async () => {
  db = new Client({ connectionString: process.env.DATABASE_URL_TEST });
  await db.connect();
  made.editor = (await db.query(`SELECT user_id FROM app_user WHERE email = 'editor@example.org'`)).rows[0].user_id;
  // A public business available in the directory, even without coordinates.
  made.business = (await db.query(`
    INSERT INTO business (project_id, pillar_id, name, slug, what_it_does, status, is_public)
    SELECT project_id, pillar_id, $1, $2, $3, 'operating', true FROM project LIMIT 1 RETURNING business_id`,
  [NAME, `content-e2e-${STAMP}`, OLD])).rows[0].business_id;
});

test.afterAll(async () => {
  await db.query(`DELETE FROM business WHERE business_id = $1`, [made.business]);
  await db?.end();
});

test('an editor drafts, publishes and restores a business profile, and the public page follows only on publish', async ({ page, context }) => {
  const staff = await createStaffSession(db, { id: made.editor, role: 'editor' }, 'e2e-only-secret');
  await context.addCookies([{ name: staff.name, value: encodeURIComponent(staff.value), domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);
  const publicCard = async () => {
    const pub = await context.newPage();
    await pub.goto('/our-work/impact-map');
    await pub.getByRole('searchbox', { name: 'Find a business or project' }).fill(NAME);
    await pub.getByRole('button', { name: NAME, exact: true }).click();
    const card = pub.locator('article.business-profile', { has: pub.getByRole('heading', { name: NAME, exact: true }) });
    await expect(card).toBeVisible();
    const text = await card.locator('p').first().textContent();
    await pub.close();
    return text.trim();
  };
  expect(await publicCard()).toBe(OLD);

  // From the staff navigation to the business.
  await page.goto('/admin/review');
  // Grouped nav (Dec 2026): Site content is under Site.
  await page.getByRole('navigation', { name: 'Staff navigation' }).locator('summary', { hasText: 'Site' }).click();
  await page.getByRole('navigation', { name: 'Staff navigation' }).getByRole('link', { name: 'Site content' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Site content' })).toBeVisible();
  await page.getByRole('link', { name: NAME }).click();
  await expect(page.getByRole('heading', { level: 1, name: NAME })).toBeVisible();

  // A refused draft keeps what was typed and says why.
  await page.getByLabel('Text').fill('Bakes <b>bread</b>');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByRole('alert')).toContainText('Use plain text only');
  await expect(page.getByLabel('Text')).toHaveValue('Bakes <b>bread</b>');

  // Draft: preview shows it; the public page doesn't.
  await page.getByLabel('Text').fill(NEW);
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByRole('status')).toContainText('Draft saved');
  await expect(page.locator('#draft-preview')).toContainText(NEW);
  expect(await publicCard()).toBe(OLD);

  // Publish: the public page shows the new text.
  await page.getByRole('button', { name: 'Publish draft' }).click();
  await expect(page.getByRole('status')).toContainText('Published');
  expect(await publicCard()).toBe(NEW);
  const { rows: v } = await db.query(`SELECT what_it_does, status FROM business_version WHERE business_id = $1 ORDER BY version_id`, [made.business]);
  expect(v).toEqual([{ what_it_does: NEW, status: 'published' }]);

  // Publish again from a second draft, so the first published one is history.
  await page.getByLabel('Text').fill(`${NEW} Open on Saturdays.`);
  await page.getByRole('button', { name: 'Save draft' }).click();
  await page.getByRole('button', { name: 'Publish draft' }).click();
  await expect(page.getByRole('status')).toContainText('Published');

  // Restore the older version: a draft only, the public page is unchanged.
  await page.getByRole('button', { name: /^Restore as draft/ }).click();
  await expect(page.getByRole('status')).toContainText('That version is now the draft');
  await expect(page.getByLabel('Text')).toHaveValue(NEW);
  expect(await publicCard()).toBe(`${NEW} Open on Saturdays.`);
  const { rows: after } = await db.query(`SELECT status FROM business_version WHERE business_id = $1 ORDER BY version_id`, [made.business]);
  expect(after.map((r) => r.status).sort()).toEqual(['archived', 'draft', 'published']);
  const { rows: [a] } = await db.query(`
    SELECT count(*) FILTER (WHERE action = 'publish')::int AS publish, count(*) FILTER (WHERE action = 'version_restore')::int AS restore
      FROM audit_log WHERE details->>'kind' = 'business' AND details->>'id' = $1`, [String(made.business)]);
  expect(a).toEqual({ publish: 2, restore: 1 });
});
