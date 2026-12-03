// Run with npx playwright test --config playwright.field-agent.config.js.
const { randomUUID } = require('node:crypto');
const { Client } = require('pg');
const { test, expect } = require('@playwright/test');
const { hashPassword } = require('../../lib/auth');
const { totpCode } = require('../helpers/totp');

const adminEmail = 'field-enrollment-admin@example.org';
const fieldEmail = 'field-enrollment-agent@example.org';
const adminPassword = 'Browser-test admin password 123';
const fieldPassword = 'Browser-test field password 456';

async function submitPassword(page, email, password, next = '') {
  await page.goto('/admin/login' + next);
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page).toHaveURL(/\/admin\/enroll-mfa$/);
}

async function submitEnrollment(page) {
  const content = page.locator('.admin-auth-content');
  await expect(content).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(content).toHaveCSS('box-shadow', 'none');
  await expect(page.locator('.admin-mfa-qr img')).toHaveAttribute('src', /^data:image\/png;base64,/);
  const setupKey = page.locator('.admin-secret code');
  await expect(setupKey).toBeHidden();
  const disclosure = page.getByText('QR code not working?', { exact: true });
  await expect(page.getByRole('link', { name: 'Go back to sign-in' })).toHaveAttribute('href', '/admin/login');
  await disclosure.press('Enter');
  await expect(setupKey).toBeVisible();
  const secret = await setupKey.innerText();
  await disclosure.click();
  await expect(setupKey).toBeHidden();
  const step = Math.floor(Date.now() / 30_000);
  const code = totpCode(secret, step);
  await page.getByLabel('Authenticator code', { exact: true }).fill(code);
  await page.getByRole('button', { name: 'Confirm and sign in' }).click();
  return { secret, step, code };
}

test('admin creates a field agent who enrolls, gets content-only staff access, and signs into the field app', async ({ page }) => {
  const db = new Client({ connectionString: process.env.DATABASE_URL_TEST });
  await db.connect();
  try {
    await db.query(
      "INSERT INTO app_user (email, full_name, role, password_hash) VALUES ($1, 'Browser Test Admin', 'admin', $2)",
      [adminEmail, await hashPassword(adminPassword)]
    );

    await submitPassword(page, adminEmail, adminPassword, '?next=%2Fadmin%2Fstaff');
    await submitEnrollment(page);
    await expect(page).toHaveURL(/\/admin\/staff$/);
    await page.getByLabel('Full name').fill('Browser Field Agent');
    await page.locator('#new-email').fill(fieldEmail);
    await page.locator('#new-role').selectOption({ label: 'Field agent' });
    await page.getByLabel('Temporary password', { exact: true }).fill(fieldPassword);
    await page.getByLabel('Confirm temporary password').fill(fieldPassword);
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('row').filter({ hasText: fieldEmail })).toContainText('Field agent');
    await page.getByRole('button', { name: 'Log out' }).click();

    await submitPassword(page, fieldEmail, fieldPassword, '?next=%2Fadmin%2Fstaff');
    const enrolled = await submitEnrollment(page);
    await expect(page).toHaveURL(/\/admin\/content$/);
    await expect(page.getByRole('heading', { name: 'Site content' })).toBeVisible();
    await page.goto('/admin');
    await expect(page).toHaveURL(/\/admin$/);
    await expect(page.getByText('You do not have permission')).toBeVisible();

    const credentials = { email: fieldEmail, password: fieldPassword, device_id: randomUUID(), device_label: 'Test phone' };
    const replay = await page.request.post('/field/api/login', { data: { ...credentials, code: enrolled.code } });
    expect(replay.status()).toBe(401);
    const nextStep = (enrolled.step + 1) * 30_000;
    await new Promise(resolve => setTimeout(resolve, Math.max(0, nextStep - Date.now() + 250)));
    const login = await page.request.post('/field/api/login', { data: { ...credentials, code: totpCode(enrolled.secret) } });
    expect(login.status()).toBe(200);
    expect((await login.json()).user.role).toBe('field');
  } finally {
    await db.end();
  }
});
