// Leaving the entry form with unsaved changes asks first (PR #19: Save is no
// longer sticky, so the agent may tap a tab before scrolling down to it).
// "Keep editing" keeps everything typed; "Leave without saving" leaves. A
// form with no changes leaves without asking.
const { test, expect } = require('@playwright/test');

test('tapping a tab with unsaved changes asks before anything is lost', async ({ page, context }) => {
  const problems = [];
  page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => { if (msg.type() === 'error') problems.push(`console: ${msg.text()}`); });
  // A native browser dialog here would be a bug: the app uses its own.
  page.on('dialog', (d) => { problems.push(`native dialog: ${d.message()}`); d.dismiss(); });
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: -9.4319, longitude: 159.9556, accuracy: 12 });

  await page.goto('/field/');
  await page.getByLabel('Email').fill('agent@example.org');
  await page.getByLabel('Password').fill('test-only-password');
  await page.getByLabel('6-digit code').fill('000000');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByLabel('Choose a 4-number PIN').fill('2580');
  await page.getByLabel('Type the PIN again').fill('2580');
  await page.getByRole('button', { name: 'Set PIN' }).click();
  await expect(page.locator('#sync-banner-text')).toHaveText('All synced ✓');

  const tab = (name) => page.locator(`#tabs a[data-tab=${name}]`);
  const dialog = page.getByRole('dialog', { name: 'Leave without saving?' });

  // ---------- no changes: leaves without asking ----------
  await tab('new').click();
  await expect(page.getByRole('heading', { name: 'New entry' })).toBeVisible();
  await page.getByLabel('Find a place').fill('test'); // searching isn't a change
  await tab('coach').click();
  await expect(page.getByRole('heading', { name: 'Coach', level: 1 })).toBeVisible();
  await expect(dialog).toHaveCount(0);

  // ---------- changes, then a tab: asks; "Keep editing" keeps them ----------
  await tab('new').click();
  await page.getByLabel('Project or business').selectOption({ label: 'Test School Literacy' });
  await page.getByLabel('Note', { exact: true }).fill('Half-typed visit note');
  await tab('home').click();
  await expect(dialog).toBeVisible();
  await expect(page).toHaveURL(/#\/new$/);            // the address was put back
  await expect(tab('new')).toHaveAttribute('aria-current', 'page');
  await dialog.getByRole('button', { name: 'Keep editing' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'New entry' })).toBeVisible();
  await expect(page.getByLabel('Note', { exact: true })).toHaveValue('Half-typed visit note');
  await expect(page.getByLabel('Project or business')).toHaveValue(/^p:\d+$/);

  // ---------- Back button too ----------
  await page.goBack();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Keep editing' }).click();
  await expect(page.getByLabel('Note', { exact: true })).toHaveValue('Half-typed visit note');

  // ---------- "Leave without saving" leaves ----------
  await tab('home').click();
  await dialog.getByRole('button', { name: 'Leave without saving' }).click();
  await expect(page.getByRole('heading', { name: /Hello, Test/ })).toBeVisible();
  await expect(page).toHaveURL(/#\/home$/);
  // Nothing was saved.
  await expect(page.getByText('No entries yet.', { exact: false })).toBeVisible();

  // ---------- a fresh form starts empty, and saving clears the guard ----------
  await tab('new').click();
  await expect(page.getByLabel('Note', { exact: true })).toHaveValue('');
  await page.getByLabel('Project or business').selectOption({ label: 'Test School Literacy' });
  await page.getByLabel('Note', { exact: true }).fill('Saved this time');
  await page.getByRole('button', { name: 'Save on this phone' }).click();
  await expect(page.getByRole('heading', { name: '✓ Saved on this phone' })).toBeVisible();
  await tab('home').click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('heading', { name: /Hello, Test/ })).toBeVisible();

  expect(problems).toEqual([]);
});
