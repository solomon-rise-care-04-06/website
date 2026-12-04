// Acceptance test (plan §8), the Phase 2 checkpoint:
//   1. sign in on a 360x800 phone as a fresh field agent
//   2. airplane mode
//   3. 10 entries (all 4 types), each with 1-2 photos; banner says 10 waiting
//   4. back online -> banner says "All synced"
//   5. DB: exactly 10 field_entry rows for this agent, every photo
//      'uploaded', newest sync_log has entries_duplicate = 0
//   6. a second sync (and a simulated "lost response" re-send) -> still 10
//   7. an editor opens /admin/review: all 10 are listed in the Pending tab
//      (signed in through test/helpers/staff-session.js until Heidi's
//      /admin/login is built)
const path = require('path');
const { Client } = require('pg');
const { test, expect } = require('@playwright/test');
const { choosePlace } = require('../helpers/field-place');
const { createStaffSession } = require('../helpers/staff-session');

const FIX = path.join(__dirname, '..', 'fixtures');
const PHOTO = path.join(FIX, 'photo-portrait-exif.jpg');
const BIG_PHOTO = path.join(FIX, 'photo-4mb.jpg');
const EMAIL = `acceptance-${Date.now()}@example.org`;

let db;
test.beforeAll(async () => {
  db = new Client({ connectionString: process.env.DATABASE_URL_TEST });
  await db.connect();
  await db.query(`INSERT INTO app_user (email, full_name, role) VALUES ($1, 'Acceptance Agent', 'field')`, [EMAIL]);
});
test.afterAll(async () => { await db?.end(); });

const q = async (sql, params) => (await db.query(sql, params)).rows;

test('10 entries with photos made offline arrive exactly once', async ({ page, context }) => {
  test.setTimeout(240_000);
  const problems = [];
  page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => { if (msg.type() === 'error') problems.push(`console: ${msg.text()}`); });
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: -9.4319, longitude: 159.9556, accuracy: 15 });

  // ---------- 1. sign in + PIN ----------
  await page.goto('/field/');
  await page.getByLabel('Email').fill(EMAIL);
  await page.getByLabel('Password').fill('test-only-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByLabel('Choose a 4-number PIN').fill('1357');
  await page.getByLabel('Type the PIN again').fill('1357');
  await page.getByRole('button', { name: 'Set PIN' }).click();
  await expect(page.locator('#sync-banner-text')).toHaveText('All synced');
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);

  // ---------- 2. airplane mode ----------
  await context.setOffline(true);
  await expect(page.locator('#net')).toHaveText('No signal');

  // ---------- 3. ten entries, each with 1-2 photos ----------
  let photoCount = 0;
  async function addPhoto(file, n, { people = false } = {}) {
    await page.locator('input[type=file][capture]').setInputFiles(file);
    await page.getByLabel(`Photo ${n} caption`).fill(`Photo ${n} for this entry`);
    const group = page.getByRole('group', { name: 'Are there people in this photo?' }).nth(n - 1);
    if (!people) {
      await group.getByLabel('No').check();
    } else {
      await group.getByLabel('Yes').check();
      const dialog = page.getByRole('dialog', { name: 'Who is in this photo?' });
      await dialog.getByRole('button', { name: 'Add a person' }).click();
      await dialog.getByLabel('Their name').fill('Mere Tagini');
      await dialog.getByLabel('Said yes out loud').check();
      await dialog.getByLabel('OK to show on the SRCA website?').check();
      await dialog.getByRole('button', { name: 'Save person' }).click();
      await dialog.getByRole('button', { name: 'Done' }).click();
    }
    photoCount += 1;
  }
  async function newEntry(type, place) {
    await page.getByRole('link', { name: 'New entry' }).click();
    await expect(page.getByRole('heading', { name: 'New entry' })).toBeVisible();
    if (type !== 'Visit') await page.locator('#f-type').getByText(type, { exact: true }).click();
    await choosePlace(page, place);
  }
  async function save() {
    await page.getByRole('button', { name: 'Save on this phone' }).click();
    await expect(page.getByRole('heading', { name: 'Saved on this phone' })).toBeVisible();
    await page.getByRole('link', { name: 'Done' }).click();
  }

  // 4 visits (one with a 4 MB camera photo, one with 2 photos and a consent)
  for (let i = 0; i < 4; i++) {
    await newEntry('Visit', 'Test School Literacy');
    await page.getByLabel('Note', { exact: true }).fill(`Visit number ${i + 1}`);
    await addPhoto(i === 0 ? BIG_PHOTO : PHOTO, 1);
    if (i === 3) await addPhoto(PHOTO, 2, { people: true });
    await save();
  }
  // 3 people-served
  for (let i = 0; i < 3; i++) {
    await newEntry('People served', 'Test Market Vendors');
    await page.getByLabel('Total people served (required)').fill(String(20 + i));
    await addPhoto(PHOTO, 1);
    await save();
  }
  // 2 business numbers: different businesses, so no same-month conflict
  for (const biz of ['Test Bakery (Test Market Vendors)', 'Test Sewing Group (Test Market Vendors)']) {
    await newEntry('Business numbers', biz);
    await page.getByLabel('Month these numbers cover').fill('2026-10');
    await page.getByLabel('Employees').fill('5');
    await page.getByLabel('Revenue (SBD)').fill('4800.5');
    await addPhoto(PHOTO, 1);
    await save();
  }
  // 1 story with 2 photos
  await newEntry('Story', 'Test School Literacy');
  await page.getByLabel('Story title').fill('Shelves from pallets');
  await page.getByLabel('The story', { exact: true }).fill('The class built a reading corner.');
  await addPhoto(PHOTO, 1);
  await addPhoto(PHOTO, 2);
  await save();

  expect(photoCount).toBe(12);
  await expect(page.locator('#sync-banner-text')).toHaveText('10 entries and 12 photos waiting · No signal');
  // Nothing reached the server while offline.
  expect(await q(`SELECT COUNT(*)::int AS n FROM field_entry fe JOIN app_user u ON u.user_id = fe.recorded_by WHERE u.email = $1`, [EMAIL]))
    .toEqual([{ n: 0 }]);

  // ---------- 4. back online ----------
  await context.setOffline(false);
  await expect(page.locator('#sync-banner-text')).toHaveText('All synced', { timeout: 90_000 });
  await expect(page.locator('.entry-list .pill', { hasText: 'Sent' })).toHaveCount(10);

  // ---------- 5. the database ----------
  const entriesSql = `SELECT fe.entry_id, fe.review_status, fe.entry_type FROM field_entry fe
                        JOIN app_user u ON u.user_id = fe.recorded_by WHERE u.email = $1`;
  const entries = await q(entriesSql, [EMAIL]);
  expect(entries).toHaveLength(10);
  expect(entries.map((e) => e.entry_type).sort()).toEqual([
    'business_metrics', 'business_metrics', 'people_served', 'people_served', 'people_served',
    'story', 'visit', 'visit', 'visit', 'visit',
  ]);
  const photos = await q(`SELECT upload_status FROM photo WHERE entry_id = ANY($1)`, [entries.map((e) => e.entry_id)]);
  expect(photos).toHaveLength(12);
  expect(photos.every((p) => p.upload_status === 'uploaded')).toBe(true);
  const logsSql = `SELECT sl.* FROM sync_log sl JOIN field_session fs ON fs.session_id = sl.session_id
                     JOIN app_user u ON u.user_id = fs.user_id WHERE u.email = $1 ORDER BY sl.sync_id DESC`;
  const [newest] = await q(logsSql, [EMAIL]);
  expect(newest).toMatchObject({ entries_received: 10, entries_new: 10, entries_duplicate: 0 });
  // The money field kept its exact value.
  expect(await q(`SELECT DISTINCT bm.revenue_sbd::text AS r FROM business_metric bm WHERE bm.entry_id = ANY($1)`, [entries.map((e) => e.entry_id)]))
    .toEqual([{ r: '4800.50' }]);
  // The consent arrived and is linked to its photo.
  expect(await q(`SELECT COUNT(*)::int AS n FROM photo_consent pc JOIN photo p ON p.photo_id = pc.photo_id WHERE p.entry_id = ANY($1)`, [entries.map((e) => e.entry_id)]))
    .toEqual([{ n: 1 }]);
  // On the phone: full-size blobs freed after upload, thumbnails kept.
  const blobs = await page.evaluate(async () => {
    const open = indexedDB.open('srca-field');
    const d = await new Promise((res) => { open.onsuccess = () => res(open.result); });
    const all = await new Promise((res) => { const r = d.transaction('photos').objectStore('photos').getAll(); r.onsuccess = () => res(r.result); });
    return all.map((p) => ({ state: p.upload_state, blob: p.blob === null, thumb: !!p.thumb }));
  });
  expect(blobs).toHaveLength(12);
  expect(blobs.every((b) => b.state === 'done' && b.blob && b.thumb)).toBe(true);

  // ---------- 6. second sync: still exactly 10 ----------
  await page.getByRole('button', { name: 'Sync now' }).click();
  await expect(page.locator('#sync-banner-text')).toHaveText('All synced');
  expect(await q(entriesSql, [EMAIL])).toHaveLength(10);

  // And the case the hash exists for: the server saved the batch but the
  // phone never heard back, so it sends all 10 again.
  await page.evaluate(async () => {
    const open = indexedDB.open('srca-field');
    const d = await new Promise((res) => { open.onsuccess = () => res(open.result); });
    const tx = d.transaction('entries', 'readwrite');
    const store = tx.objectStore('entries');
    const all = await new Promise((res) => { const r = store.getAll(); r.onsuccess = () => res(r.result); });
    for (const e of all) store.put({ ...e, sync_state: 'local', base_version: 0 });
    await new Promise((res) => { tx.oncomplete = res; });
  });
  await page.reload();
  await page.getByLabel('Enter your PIN to open the app.').fill('1357');
  await page.getByRole('button', { name: 'Enter', exact: true }).click();
  await expect(page.locator('#sync-banner-text')).toHaveText('All synced', { timeout: 60_000 });
  expect(await q(entriesSql, [EMAIL])).toHaveLength(10);
  const [retry] = await q(logsSql, [EMAIL]);
  expect(retry).toMatchObject({ entries_received: 10, entries_new: 0, entries_duplicate: 10 });

  // ---------- 7. an editor sees all 10 in /admin/review ----------
  const [editor] = await q(`SELECT user_id FROM app_user WHERE email = 'editor@example.org'`);
  // Same secret as playwright.config.js webServer.env.SESSION_SECRET.
  const staff = await createStaffSession(db, { id: editor.user_id, role: 'editor', mfaPassed: true }, 'e2e-only-secret');
  await context.addCookies([{ name: staff.name, value: encodeURIComponent(staff.value), domain: 'localhost', path: '/',
    httpOnly: true, sameSite: 'Lax' }]);
  const admin = await context.newPage();
  admin.on('pageerror', (err) => problems.push(`admin pageerror: ${err.message}`));
  admin.on('console', (msg) => { if (msg.type() === 'error') problems.push(`admin console: ${msg.text()}`); });
  const res = await admin.goto('/admin/review');
  expect(res.status()).toBe(200);
  await expect(admin.getByRole('heading', { level: 1, name: 'Review field entries' })).toBeVisible();
  await expect(admin.getByRole('link', { name: /^Pending/ })).toHaveAttribute('aria-current', 'page');
  const rows = admin.getByRole('table').locator('tbody tr').filter({ hasText: 'Acceptance Agent' });
  await expect(rows).toHaveCount(10);
  // Each row links to its detail page, which opens for the editor.
  await rows.first().getByRole('rowheader').getByRole('link').click();
  await expect(admin.getByRole('button', { name: 'Approve' })).toBeVisible();
  await admin.close();

  expect(problems).toEqual([]);
});
