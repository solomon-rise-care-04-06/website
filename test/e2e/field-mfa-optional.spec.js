// MFA policy through the real forms: field agents may skip the authenticator
// (and then sign in to /field with a password), admins may not.
const { Client } = require('pg');
const { test, expect } = require('@playwright/test');
const { hashPassword } = require('../../lib/auth');
const { createStaffLogin } = require('../helpers/staff-login');

const STAMP = Date.now();
const FIELD = `mfa-skip-agent-${STAMP}@example.org`;
const PLAIN_ADMIN = `mfa-noskip-admin-${STAMP}@example.org`;
const MFA_ADMIN = `mfa-code-admin-${STAMP}@example.org`;
const MFA_FIELD = `mfa-code-field-${STAMP}@example.org`;
const PASSWORD = 'Browser-test password for MFA 321';
let db;

test.beforeAll(async () => {
  db = new Client({ connectionString: process.env.DATABASE_URL_TEST });
  await db.connect();
  const hash = await hashPassword(PASSWORD);
  await db.query(
    `INSERT INTO app_user (email, full_name, role, password_hash) VALUES ($1, 'Skip Agent', 'field', $3), ($2, 'No-skip Admin', 'admin', $3)`,
    [FIELD, PLAIN_ADMIN, hash]);
});
test.afterAll(async () => {
  const emails = [FIELD, PLAIN_ADMIN, MFA_ADMIN, MFA_FIELD];
  await db.query(`DELETE FROM field_session WHERE user_id IN (SELECT user_id FROM app_user WHERE email::text = ANY($1))`, [emails]);
  await db.query(`DELETE FROM audit_log WHERE user_id IN (SELECT user_id FROM app_user WHERE email::text = ANY($1))
                     OR (table_name = 'app_user' AND record_id IN (SELECT user_id::text FROM app_user WHERE email::text = ANY($1)))`, [emails]);
  await db.query(`DELETE FROM app_user WHERE email::text = ANY($1)`, [emails]);
  await db.end();
});

async function passwordStep(page, email, password) {
  await page.goto('/admin/login');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Continue' }).click();
}

test('a field agent skips the authenticator, then signs in on the phone without a code and sees the reminder once', async ({ page }) => {
  await passwordStep(page, FIELD, PASSWORD);
  await expect(page.getByRole('heading', { name: 'Set up an authenticator (recommended)' })).toBeVisible();
  await expect(page.locator('.admin-mfa-qr img')).toBeVisible();
  await expect(page.locator('.admin-secret code')).toBeHidden();
  await page.getByRole('button', { name: 'Skip for now' }).click();
  await expect(page.getByRole('heading', { name: 'You’re set up.' })).toBeVisible();
  await expect(page.getByText('Open the field app and sign in with the same email and password.')).toBeVisible();
  const { rows } = await db.query(
    `SELECT count(*)::int AS n FROM audit_log WHERE action = 'mfa_skip' AND record_id = (SELECT user_id::text FROM app_user WHERE email = $1)`, [FIELD]);
  expect(rows[0].n).toBe(1);

  // The field app, from the link. The test server's stub password stands in
  // for the real one here; this account goes straight to PIN setup.
  await page.getByRole('link', { name: 'Open the field app' }).click();
  await page.getByLabel('Email').fill(FIELD);
  await page.getByLabel('Password').fill('test-only-password');
  await expect(page.getByLabel('Authenticator code')).toHaveCount(0);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByLabel('Choose a 4-number PIN').fill('1357');
  await page.getByLabel('Type the PIN again').fill('1357');
  await page.getByRole('button', { name: 'Set PIN' }).click();
  await expect(page.getByRole('heading', { name: /Hello, Skip/ })).toBeVisible();
  // No nagging on other screens.
  await expect(page.getByText('Recommended: add an authenticator')).toHaveCount(0);

  await page.getByRole('link', { name: 'Me', exact: true }).click();
  const note = page.getByRole('region', { name: 'Recommended: add an authenticator to protect your account' });
  await expect(note).toBeVisible();
  await expect(note).toContainText('/admin/login');
  await note.getByRole('button', { name: 'Dismiss' }).click();
  await expect(note).toHaveCount(0);
  await page.getByRole('link', { name: 'Home', exact: true }).click();
  await page.getByRole('link', { name: 'Me', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Me', level: 1 })).toBeVisible();
  await expect(page.getByText('Recommended: add an authenticator')).toHaveCount(0);
});

test('the field app asks for a code only after verifying the password', async ({ page }) => {
  await createStaffLogin(db, { email: MFA_FIELD, role: 'field', fullName: 'Field Agent With Authenticator' });
  await page.goto('/field/');
  const code = page.getByLabel('Authenticator code');
  await expect(code).toHaveCount(0);
  await page.getByLabel('Email').fill(MFA_FIELD);
  await page.getByLabel('Password').fill('wrong password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveText('Email or password is incorrect.');
  await expect(code).toHaveCount(0);

  await page.getByLabel('Password').fill('test-only-password');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(code).toBeFocused();
  await expect(page.getByLabel('Password')).toHaveCount(0);
  await code.fill('111111');
  await page.getByRole('button', { name: 'Verify and sign in' }).click();
  await expect(page.getByText('That code was not accepted.', { exact: false })).toBeVisible();
  await code.fill('000000');
  await page.getByRole('button', { name: 'Verify and sign in' }).click();
  await expect(page.getByLabel('Choose a 4-number PIN')).toBeVisible();
});

test('an admin gets no skip, and an admin with an authenticator still needs the code', async ({ page }) => {
  await passwordStep(page, PLAIN_ADMIN, PASSWORD);
  await expect(page.getByRole('heading', { name: 'Set up your authenticator' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Skip for now' })).toHaveCount(0);
  // Posting the skip form by hand is refused too.
  const token = await page.locator('input[name=_csrf]').first().inputValue();
  const res = await page.request.post('/admin/enroll-mfa/skip', { form: { _csrf: token } });
  expect(res.status()).toBe(403);
  await page.goto('/admin');
  await expect(page).toHaveURL(/\/admin\/login/);

  const staff = await createStaffLogin(db, { email: MFA_ADMIN, role: 'admin', fullName: 'Code Admin' });
  await passwordStep(page, staff.email, staff.password);
  await expect(page).toHaveURL(/\/admin\/mfa$/);
  await page.getByLabel('Authenticator code').fill(staff.code() === '000000' ? '111111' : '000000');
  await page.getByRole('button', { name: 'Verify and sign in' }).click();
  await expect(page.getByRole('alert')).toContainText('That code was not accepted');
  await page.getByLabel('Authenticator code').fill(staff.code());
  await page.getByRole('button', { name: 'Verify and sign in' }).click();
  await expect(page).toHaveURL(/\/admin$/);
});
