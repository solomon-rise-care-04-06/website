// Phase 4 browser check (plan §9): a same_entry conflict made through the
// field API is resolved in /admin/conflicts by an editor, using only the
// keyboard, and the list is empty afterwards. Then it's approved from the
// review page, which proves real browser POSTs pass the same-origin check.
// The app is started and STOPPED by playwright.config.js (webServer).
const crypto = require('crypto');
const { Client } = require('pg');
const { test, expect } = require('@playwright/test');
const { createStaffSession } = require('../helpers/staff-session');

// Staff use desktops (plan §5), not the phone viewport the field specs use.
test.use({ viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: false });

const EMAIL = `conflict-agent-${Date.now()}@example.org`;
let db;
test.beforeAll(async () => {
  db = new Client({ connectionString: process.env.DATABASE_URL_TEST });
  await db.connect();
  await db.query(`INSERT INTO app_user (email, full_name, role) VALUES ($1, 'Conflict Agent', 'field')`, [EMAIL]);
});
test.afterAll(async () => { await db?.end(); });

test('an editor resolves a same_entry conflict in the browser and the list empties', async ({ page, context, request }) => {
  const problems = [];
  page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => { if (msg.type() === 'error') problems.push(`console: ${msg.text()}`); });

  // ---------- 1. a same_entry conflict, through the API ----------
  const deviceId = crypto.randomUUID();
  const login = await request.post('/field/api/login', {
    data: { email: EMAIL, password: 'test-only-password', code: '000000', device_id: deviceId },
  });
  expect(login.ok()).toBe(true);
  const { token } = await login.json();
  const { rows: [{ project_id: projectId }] } = await db.query(`SELECT project_id FROM project WHERE slug = 'test-school-literacy'`);

  const entryId = crypto.randomUUID();
  const entry = (note, baseVersion) => ({
    entry_id: entryId, base_version: baseVersion, entry_type: 'visit', project_id: projectId, business_id: null,
    entry_date: '2026-11-20', people_served: 8, latitude: -9.433, longitude: 159.95, gps_accuracy_m: 12,
    location_source: 'gps', note, recorded_at: '2026-11-20T02:00:00.000Z', metrics: null, story: null, photos: [],
  });
  const sync = async (e) => {
    const res = await request.post('/field/api/sync', {
      headers: { Authorization: `Bearer ${token}` }, data: { device_id: deviceId, entries: [e] },
    });
    expect(res.ok()).toBe(true);
    return (await res.json()).results[0].status;
  };
  expect(await sync(entry('First visit', 0))).toBe('accepted');          // v1
  expect(await sync(entry('Second phone edits it', 1))).toBe('updated');  // v2 (as if from another phone)
  expect(await sync(entry('Edit made offline from v1', 1))).toBe('conflict');

  // ---------- 2. sign in as an editor ----------
  const { rows: [editor] } = await db.query(`SELECT user_id FROM app_user WHERE email = 'editor@example.org'`);
  // Same secret as playwright.config.js webServer.env.SESSION_SECRET.
  const staff = await createStaffSession(db, { id: editor.user_id, role: 'editor', mfaPassed: true }, 'e2e-only-secret');
  await context.addCookies([{ name: staff.name, value: encodeURIComponent(staff.value), domain: 'localhost', path: '/',
    httpOnly: true, sameSite: 'Lax' }]);

  // ---------- 3. list -> detail ----------
  await page.goto('/admin/conflicts');
  await expect(page.getByRole('heading', { level: 2, name: 'Open (1)' })).toBeVisible();
  await page.getByRole('table').first().getByRole('link', { name: 'Test School Literacy' }).click();
  await expect(page.getByText('the server copy (left) stays in place')).toBeVisible();
  await expect(page.getByRole('columnheader', { name: 'Server copy (version 2)' })).toBeVisible();

  // ---------- 4. choose with the keyboard ----------
  const left = page.getByRole('radio', { name: /Note: keep the left value/ });
  const right = page.getByRole('radio', { name: /Note: keep the right value/ });
  await expect(left).toBeChecked();
  await left.focus();
  await page.keyboard.press('ArrowDown');          // radios in a group: arrows move the choice
  await expect(right).toBeChecked();
  await expect(right).toBeFocused();
  await page.getByRole('button', { name: 'Save my choices' }).focus();
  await page.keyboard.press('Enter');

  // ---------- 5. back on the list, nothing open ----------
  await expect(page).toHaveURL(/\/admin\/conflicts$/);
  await expect(page.getByRole('status')).toContainText('Conflict resolved: kept the right copy');
  await expect(page.getByRole('heading', { level: 2, name: 'Open (0)' })).toBeVisible();
  await expect(page.getByText('No open conflicts.')).toBeVisible();

  const { rows: [row] } = await db.query(`SELECT note, version, review_status FROM field_entry WHERE entry_id = $1`, [entryId]);
  expect(row).toEqual({ note: 'Edit made offline from v1', version: 3, review_status: 'pending' });
  const { rows: [c] } = await db.query(`SELECT resolution, resolved_by FROM sync_conflict WHERE entry_id = $1`, [entryId]);
  expect(c).toEqual({ resolution: 'kept_incoming', resolved_by: editor.user_id });

  // ---------- 6. now it can be approved, from the browser too ----------
  // (A real browser form POST through the same-origin check: the vitest
  // tests set the Origin header by hand, so only this proves it works.)
  await page.goto(`/admin/review/${entryId}`);
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page).toHaveURL(/\/admin\/review$/);
  await expect(page.getByRole('status')).toContainText('Approved');
  const { rows: [approved] } = await db.query(`SELECT review_status FROM field_entry WHERE entry_id = $1`, [entryId]);
  expect(approved.review_status).toBe('approved');

  expect(problems).toEqual([]);
});
