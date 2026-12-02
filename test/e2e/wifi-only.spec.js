// Wi-Fi-only photos (plan §3.4 step 5, #11): with the setting on and no
// Wi-Fi, entry text still syncs but photos wait, and the banner says so.
// (Desktop Chromium reports no connection type, which the app treats as
// mobile data, exactly like an unknown type on a phone.)
const path = require('path');
const { Client } = require('pg');
const { test, expect } = require('@playwright/test');

const EMAIL = `wifi-${Date.now()}@example.org`;
let db;
test.beforeAll(async () => {
  db = new Client({ connectionString: process.env.DATABASE_URL_TEST });
  await db.connect();
  await db.query(`INSERT INTO app_user (email, full_name, role) VALUES ($1, 'Wifi Agent', 'field')`, [EMAIL]);
});
test.afterAll(async () => { await db?.end(); });

test('photos wait for Wi-Fi; entries still sync', async ({ page }) => {
  await page.goto('/field/');
  await page.getByLabel('Email').fill(EMAIL);
  await page.getByLabel('Password').fill('test-only-password');
  await page.getByLabel('6-digit code').fill('000000');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByLabel('Choose a 4-number PIN').fill('2468');
  await page.getByLabel('Type the PIN again').fill('2468');
  await page.getByRole('button', { name: 'Set PIN' }).click();
  await expect(page.locator('#sync-banner-text')).toHaveText('All synced ✓');

  await page.getByRole('link', { name: 'Me', exact: true }).click();
  await page.getByLabel('Upload photos on Wi-Fi only').check();
  await page.getByRole('link', { name: 'Home', exact: true }).click();

  await page.getByRole('link', { name: '＋ New entry' }).click();
  await page.getByLabel('Project or business').selectOption({ label: 'Test School Literacy' });
  await page.getByLabel('Note', { exact: true }).fill('Wi-Fi test');
  await page.locator('input[type=file][capture]').setInputFiles(path.join(__dirname, '..', 'fixtures', 'photo-portrait-exif.jpg'));
  await page.getByLabel('Photo 1 caption').fill('Classroom');
  await page.getByRole('group', { name: 'Are there people in this photo?' }).getByLabel('No').check();
  await page.getByRole('button', { name: 'Save on this phone' }).click();
  await page.getByRole('link', { name: 'Done' }).click();

  // Online, so saving triggers a sync: the entry goes, the photo waits.
  await expect(page.locator('#sync-banner-text')).toHaveText('1 photo waiting for Wi-Fi');
  const rows = (await db.query(
    `SELECT p.upload_status FROM photo p JOIN field_entry fe ON fe.entry_id = p.entry_id
       JOIN app_user u ON u.user_id = fe.recorded_by WHERE u.email = $1`, [EMAIL])).rows;
  expect(rows).toEqual([{ upload_status: 'pending' }]);

  // Turning the setting off lets it go on the next sync.
  await page.getByRole('link', { name: 'Me', exact: true }).click();
  await page.getByLabel('Upload photos on Wi-Fi only').uncheck();
  await page.getByRole('link', { name: 'Home', exact: true }).click();
  await page.getByRole('button', { name: 'Sync now' }).click();
  await expect(page.locator('#sync-banner-text')).toHaveText('All synced ✓');
  const after = (await db.query(
    `SELECT p.upload_status FROM photo p JOIN field_entry fe ON fe.entry_id = p.entry_id
       JOIN app_user u ON u.user_id = fe.recorded_by WHERE u.email = $1`, [EMAIL])).rows;
  expect(after).toEqual([{ upload_status: 'uploaded' }]);
});
