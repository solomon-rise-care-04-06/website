// Deleting test accounts from /admin/staff, in a browser: tick two accounts
// (one unused, one with a field entry), "Delete selected accounts…", the
// confirm page splits them (and only sends the unused one), Delete removes it. axe on the
// staff page and the confirm page. SHOT_DIR=<dir> saves both at 360 and 1280.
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
const ids = {};
let db;

test.beforeAll(async () => {
  db = new Client({ connectionString: process.env.DATABASE_URL_TEST });
  await db.connect();
  for (const [key, role] of [['admin', 'admin'], ['unused', 'field'], ['worker', 'field']]) {
    ids[key] = (await db.query(`INSERT INTO app_user (email, full_name, role, mfa_enabled) VALUES ($1, $2, $3, $4) RETURNING user_id`,
      [`e2e-del-${key}-${TAG}@example.org`, `E2E ${key} ${TAG}`, role, key === 'worker'])).rows[0].user_id;
  }
  const project = (await db.query(`SELECT project_id FROM project ORDER BY project_id LIMIT 1`)).rows[0].project_id;
  ids.entry = crypto.randomUUID();
  await db.query(`INSERT INTO field_entry (entry_id, project_id, entry_type, entry_date, recorded_by, recorded_at)
                  VALUES ($1, $2, 'visit', '2026-11-01', $3, now())`, [ids.entry, project, ids.worker]);
});

test.afterAll(async () => {
  await db.query(`DELETE FROM field_entry WHERE entry_id = $1`, [ids.entry]);
  await db.query(`DELETE FROM "session" WHERE sess->'user'->>'email' LIKE $1`, [`%${TAG}%`]);
  await db.query(`DELETE FROM audit_log WHERE user_id = ANY($1)`, [[ids.admin, ids.unused, ids.worker]]);
  await db.query(`DELETE FROM app_user WHERE email LIKE $1`, [`%${TAG}%`]);
  await db.end();
});

const axe = async (page) => (await new AxeBuilder({ page }).withTags(AXE_TAGS)
  .exclude('[aria-label="Staff navigation"]').analyze())
  .violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
async function shots(page, name) {
  if (!SHOT_DIR) return;
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  for (const width of [360, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.screenshot({ path: path.join(SHOT_DIR, `${name}-${width}.png`), fullPage: true });
  }
  await page.setViewportSize({ width: 1280, height: 900 });
}

test.use({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false });

test('tick accounts, confirm, delete only the unused one', async ({ page, context }) => {
  const s = await createStaffSession(db, { id: ids.admin, role: 'admin' }, 'e2e-only-secret');
  await context.addCookies([{ name: s.name, value: encodeURIComponent(s.value), domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);

  await page.goto('/admin/staff');
  const yourRow = page.getByRole('row', { name: new RegExp(`E2E admin ${TAG}`) });
  const workerRow = page.getByRole('row', { name: new RegExp(`E2E worker ${TAG}`) });
  await expect(yourRow.getByText('Your account')).toBeVisible();
  await expect(yourRow.getByRole('button', { name: /Manage access/ })).toHaveCount(0);
  const dialog = page.getByRole('dialog', { name: 'Manage access' });
  await expect(dialog).toBeHidden();
  const access = workerRow.getByRole('button', { name: /Manage access/ });
  const rowHeight = await workerRow.evaluate((row) => row.offsetHeight);
  await access.press('Enter');
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAccessibleDescription(`E2E worker ${TAG} e2e-del-worker-${TAG}@example.org`);
  expect(await workerRow.evaluate((row) => row.offsetHeight)).toBe(rowHeight);
  const role = dialog.locator('.admin-role-picker summary');
  await expect(role).toBeFocused();
  await expect(role).toContainText('Field agent');
  await expect(dialog.getByRole('button', { name: 'Disable' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Reset MFA' })).toBeVisible();
  expect(await axe(page)).toEqual([]);
  await role.press('Enter');
  const fieldAgent = dialog.getByRole('radio', { name: 'Field agent' });
  const viewer = dialog.getByRole('radio', { name: 'Viewer' });
  await expect(fieldAgent).toBeFocused();
  await fieldAgent.press('ArrowUp');
  await expect(viewer).toBeChecked();
  await expect(viewer.locator('..')).toHaveCSS('background-color', 'rgb(255, 211, 116)');
  await expect(role).toContainText('Viewer');
  expect(await axe(page)).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(viewer).toBeHidden();
  await expect(role).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(access).toBeFocused();

  await page.setViewportSize({ width: 360, height: 600 });
  await access.click();
  await expect(role).toContainText('Field agent');
  const bounds = await dialog.boundingBox();
  expect(bounds.x).toBeGreaterThan(0);
  expect(bounds.x + bounds.width).toBeLessThan(360);
  await expect(dialog.getByRole('button', { name: 'Save role' })).toBeInViewport();
  await role.click();
  const editor = dialog.getByRole('radio', { name: 'Editor' });
  const editorOption = editor.locator('..');
  await editorOption.hover();
  await expect(editorOption).toHaveCSS('background-color', 'rgb(255, 211, 116)');
  await editorOption.click();
  await expect(role).toContainText('Editor');
  await expect(editor).toBeHidden();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toBeHidden();
  await expect(access).toBeFocused();
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(page.getByRole('checkbox', { name: `Select e2e-del-admin-${TAG}@example.org to delete` })).toHaveCount(0);
  await page.getByRole('checkbox', { name: `Select e2e-del-unused-${TAG}@example.org to delete` }).check();
  await page.getByRole('checkbox', { name: `Select e2e-del-worker-${TAG}@example.org to delete` }).check();
  expect(await axe(page)).toEqual([]);
  await shots(page, 'staff-delete-list');
  await page.getByRole('button', { name: 'Delete selected accounts…' }).click();

  await expect(page.getByRole('heading', { level: 1, name: 'Delete staff accounts' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: '1 account will be deleted' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: "1 account can't be deleted" })).toBeVisible();
  expect(await axe(page)).toEqual([]);
  await shots(page, 'staff-delete-confirm');
  await page.getByRole('button', { name: 'Delete 1 account' }).click();

  await expect(page).toHaveURL(/\/admin\/staff\?notice=deleted&deleted=1&kept=0$/);
  await expect(page.getByRole('status')).toHaveText('1 account deleted.');
  await expect(page.getByRole('rowheader', { name: new RegExp(`e2e-del-unused-${TAG}`) })).toHaveCount(0);
  await expect(page.getByRole('rowheader', { name: new RegExp(`e2e-del-worker-${TAG}`) })).toBeVisible();
});
