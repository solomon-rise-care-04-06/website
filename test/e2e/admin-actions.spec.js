// Our staff pages with Heidi's REAL login (Phase 6 A/A2). An editor signs in
// through /admin/login (password) and /admin/mfa (authenticator code), lands
// back on /admin/review, sees the account area, and then submits each review
// form for real in the browser: Reject (with a note), Edit, Approve. (Resolve
// a conflict is submitted for real in conflicts.spec.js.) A POST without the
// CSRF token is refused, and Log out ends the session.
const crypto = require('crypto');
const { Client } = require('pg');
const { test, expect } = require('@playwright/test');
const { createStaffLogin } = require('../helpers/staff-login');

// Staff use desktops (plan §5).
test.use({ viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: false });

const STAMP = Date.now();
const AGENT = `actions-agent-${STAMP}@example.org`;
let db;
let staff;
test.beforeAll(async () => {
  db = new Client({ connectionString: process.env.DATABASE_URL_TEST });
  await db.connect();
  await db.query(`INSERT INTO app_user (email, full_name, role) VALUES ($1, 'Actions Agent', 'field')`, [AGENT]);
  staff = await createStaffLogin(db, { email: `login-editor-${STAMP}@example.org`, role: 'editor', fullName: 'Login Editor' });
});
test.afterAll(async () => { await db?.end(); });

test('an editor signs in with Heidi\'s login, then rejects, edits and approves through the real forms', async ({ page, request, baseURL }) => {
  const problems = [];
  page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => { if (msg.type() === 'error') problems.push(`console: ${msg.text()}`); });

  // ---------- three pending entries, through the field API ----------
  const deviceId = crypto.randomUUID();
  const login = await request.post('/field/api/login', {
    data: { email: AGENT, password: 'test-only-password', code: '000000', device_id: deviceId },
  });
  expect(login.ok()).toBe(true);
  const { token } = await login.json();
  const { rows: [{ project_id: projectId }] } = await db.query(`SELECT project_id FROM project WHERE slug = 'test-school-literacy'`);
  const ids = { reject: crypto.randomUUID(), edit: crypto.randomUUID(), csrf: crypto.randomUUID() };
  const entries = Object.entries(ids).map(([what, id]) => ({
    entry_id: id, base_version: 0, entry_type: 'visit', project_id: projectId, business_id: null,
    entry_date: '2026-11-20', people_served: 5, latitude: -9.433, longitude: 159.95, gps_accuracy_m: 12,
    location_source: 'gps', note: `Entry to ${what}`, recorded_at: '2026-11-20T02:00:00.000Z', metrics: null, story: null, photos: [],
  }));
  const sync = await request.post('/field/api/sync', { headers: { Authorization: `Bearer ${token}` }, data: { device_id: deviceId, entries } });
  expect((await sync.json()).results.map((r) => r.status)).toEqual(['accepted', 'accepted', 'accepted']);
  const row = async (id) => (await db.query(
    `SELECT review_status, review_note, note, version FROM field_entry WHERE entry_id = $1`, [id])).rows[0];

  // ---------- Heidi's login: password, then authenticator code ----------
  await page.goto('/admin/review');
  await expect(page).toHaveURL(/\/admin\/login\?next=%2Fadmin%2Freview$/);
  await page.getByLabel('Email', { exact: true }).fill(staff.email);
  await page.getByLabel('Password').fill(staff.password);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page).toHaveURL(/\/admin\/mfa$/);
  await page.getByLabel('Authenticator code').fill(staff.code());
  await page.getByRole('button', { name: 'Verify and sign in' }).click();
  await expect(page).toHaveURL(/\/admin\/review$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Review field entries' })).toBeVisible();

  // ---------- the shared header keeps sign-out available ----------
  const header = page.getByRole('banner');
  await expect(header.getByText(staff.email, { exact: true })).toHaveCount(0);
  await expect(header.getByText('Editor', { exact: true })).toHaveCount(0);
  await expect(header.getByRole('button', { name: 'Log out' })).toBeVisible();

  // ---------- Reject, with a note ----------
  await page.goto(`/admin/review/${ids.reject}`);
  await page.getByLabel('Note to the field agent (required)').fill('Please add how many children came.');
  await page.getByRole('button', { name: 'Reject' }).click();
  await expect(page).toHaveURL(/\/admin\/review$/);
  await expect(page.getByRole('status')).toContainText('Sent back to the field agent with your note.');
  expect(await row(ids.reject)).toMatchObject({ review_status: 'rejected', review_note: 'Please add how many children came.' });

  // ---------- Edit ----------
  await page.goto(`/admin/review/${ids.edit}`);
  await page.getByLabel('Note', { exact: true }).fill('Corrected by the reviewer');
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/review/${ids.edit}$`));
  await expect(page.getByRole('status')).toContainText('Saved. The entry is now version 2.');
  expect(await row(ids.edit)).toMatchObject({ review_status: 'pending', note: 'Corrected by the reviewer', version: 2 });

  // ---------- Approve (the edited entry) ----------
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page).toHaveURL(/\/admin\/review$/);
  await expect(page.getByRole('status')).toContainText('Approved');
  expect((await row(ids.edit)).review_status).toBe('approved');

  // ---------- same origin, signed in, but no CSRF token: refused ----------
  const forged = await page.request.post(`/admin/review/${ids.csrf}/approve`, { form: {}, headers: { Origin: baseURL } });
  expect(forged.status()).toBe(403);
  expect(await row(ids.csrf)).toMatchObject({ review_status: 'pending', version: 1 });

  // ---------- /admin/conflicts opens with the same session ----------
  const conflicts = await page.goto('/admin/conflicts');
  expect(conflicts.status()).toBe(200);
  await expect(page.getByRole('heading', { level: 1, name: 'Sync conflicts' })).toBeVisible();
  await expect(page.getByRole('banner').getByText(staff.email, { exact: true })).toHaveCount(0);

  // ---------- Log out ends the session ----------
  await page.getByRole('banner').getByRole('button', { name: 'Log out' }).click();
  await page.goto('/admin/review');
  await expect(page).toHaveURL(/\/admin\/login\?next=/);

  expect(problems).toEqual([]);
});
