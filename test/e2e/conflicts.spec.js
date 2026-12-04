// Phase 4 browser check (plan §9): a same_entry conflict made through the
// field API is resolved in /admin/conflicts by an editor through the real
// forms: Suggest a merge (fake AI, playwright.config.js) -> Use suggestion ->
// Resolve, with the keyboard, and the list is empty afterwards. Then it's approved from the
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

test('an editor asks for a merge suggestion, uses it, resolves, and the list empties', async ({ page, context, request }) => {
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
  const entry = (note, baseVersion, people = 8) => ({
    entry_id: entryId, base_version: baseVersion, entry_type: 'visit', project_id: projectId, business_id: null,
    entry_date: '2026-11-20', people_served: people, latitude: -9.433, longitude: 159.95, gps_accuracy_m: 12,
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
  expect(await sync(entry('Edit made offline from v1', 1, 9))).toBe('conflict');

  // ---------- 2. sign in as an editor ----------
  const { rows: [editor] } = await db.query(`SELECT user_id FROM app_user WHERE email = 'editor@example.org'`);
  // Same secret as playwright.config.js webServer.env.SESSION_SECRET.
  const staff = await createStaffSession(db, { id: editor.user_id, role: 'editor', mfaPassed: true }, 'e2e-only-secret');
  await context.addCookies([{ name: staff.name, value: encodeURIComponent(staff.value), domain: 'localhost', path: '/',
    httpOnly: true, sameSite: 'Lax' }]);

  // ---------- 3. list -> detail ----------
  await page.goto('/admin/conflicts');
  await expect(page.getByRole('heading', { level: 2, name: 'Open conflicts (1)' })).toBeVisible();
  await page.getByRole('link', { name: 'Review conflict: Test School Literacy' }).click();
  await expect(page.getByText('2 fields differ: People served (8 vs 9) and Note.')).toBeVisible();
  await expect(page.getByText('the server copy (A) stays in place')).toBeVisible();
  const row = (label) => page.getByRole('row').filter({ has: page.getByRole('rowheader', { name: label }) });
  await expect(row('People served').getByRole('radio', { name: 'Keep A' })).toBeChecked();
  await expect(row('Note').getByRole('radio', { name: 'Keep A' })).toBeChecked();
  await page.screenshot({ path: test.info().outputPath('conflict-before-suggestion.png'), fullPage: true });

  // ---------- 4. Suggest a merge -> Use suggestion: only pre-fills ----------
  await page.getByRole('button', { name: 'Suggest a merge' }).click();
  await expect(page.getByText('Suggestion only. You decide.')).toBeVisible();
  await expect(page.getByText('People served: keep B (9)')).toBeVisible();
  await page.getByRole('button', { name: 'Use suggestion' }).click();
  await expect(page.getByText('Nothing has been saved.')).toBeVisible();
  await expect(row('People served').getByRole('radio', { name: 'Keep B' })).toBeChecked();
  await expect(row('Note').getByRole('radio', { name: 'Keep B' })).toBeChecked();
  const still = await db.query(`SELECT c.resolved_at, e.version FROM sync_conflict c JOIN field_entry e USING (entry_id) WHERE c.entry_id = $1`, [entryId]);
  expect(still.rows[0]).toEqual({ resolved_at: null, version: 2 });            // nothing happened yet

  // ---------- 5. staff change one choice back with the keyboard, then Resolve ----------
  const peopleB = row('People served').getByRole('radio', { name: 'Keep B' });
  await peopleB.focus();
  await page.keyboard.press('ArrowUp');            // radios in a group: arrows move the choice
  await expect(row('People served').getByRole('radio', { name: 'Keep A' })).toBeChecked();
  await page.getByRole('button', { name: 'Resolve', exact: true }).focus();
  await page.keyboard.press('Enter');

  // ---------- back on the list, nothing open ----------
  await expect(page).toHaveURL(/\/admin\/conflicts$/);
  await expect(page.getByRole('status')).toContainText('Conflict resolved.');
  await expect(page.getByRole('list', { name: /Recently resolved/ }).getByText('Copies merged')).toBeVisible();
  await expect(page.getByRole('heading', { level: 2, name: 'Open conflicts' })).toBeVisible();
  await expect(page.getByText('No open conflicts.')).toBeVisible();

  const { rows: [row1] } = await db.query(`SELECT note, people_served, version, review_status FROM field_entry WHERE entry_id = $1`, [entryId]);
  expect(row1).toEqual({ note: 'Edit made offline from v1', people_served: 8, version: 3, review_status: 'pending' });
  const { rows: [c] } = await db.query(`SELECT resolution, resolved_by FROM sync_conflict WHERE entry_id = $1`, [entryId]);
  expect(c).toEqual({ resolution: 'merged', resolved_by: editor.user_id });
  const { rows: [log] } = await db.query(`SELECT count(*)::int AS n FROM ai_call_log WHERE feature = 'conflict_merge' AND status = 'ok'`);
  expect(log.n).toBeGreaterThanOrEqual(1);

  // ---------- 6. now it can be approved, from the browser too ----------
  // (A real browser form POST through the same-origin check: the vitest
  // tests set the Origin header by hand, so only this proves it works.)
  await page.goto('/admin/review?status=pending');
  await page.locator(`.review-list-action a[href="/admin/review/${entryId}"]`).click();
  await page.getByRole('link', { name: 'Go to decision' }).click();
  await expect(page.getByRole('heading', { name: 'Decision' })).toBeFocused();
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page).toHaveURL(/\/admin\/review$/);
  await expect(page.getByRole('status').filter({ hasText: 'Approved. It now counts on the public site.' })).toBeVisible();
  const { rows: [approved] } = await db.query(`SELECT review_status FROM field_entry WHERE entry_id = $1`, [entryId]);
  expect(approved.review_status).toBe('approved');

  expect(problems).toEqual([]);
});
