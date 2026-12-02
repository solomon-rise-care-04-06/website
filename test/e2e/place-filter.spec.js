// "Find a place" on the entry form (field-ui-polish): typing "water" leaves
// Auki Water Tanks selectable (and, as the only match, selects it); typing
// "zzz" shows the no-match message, and Clear search brings the list back.
// The matching rules themselves are unit-tested in test/field-client.test.js.
const { Client } = require('pg');
const { test, expect } = require('@playwright/test');

let db;
test.beforeAll(async () => {
  db = new Client({ connectionString: process.env.DATABASE_URL_TEST });
  await db.connect();
  // Removed in afterAll: other tests count the places in the test DB.
  await db.query(
    `INSERT INTO project (pillar_id, name, slug, latitude, longitude, status)
     VALUES ((SELECT pillar_id FROM pillar WHERE slug = 'basic-needs'), 'Auki Water Tanks', 'test-auki-water-tanks', -8.7676, 160.7034, 'active')
     ON CONFLICT (slug) DO NOTHING`);
});
test.afterAll(async () => {
  await db?.query(`DELETE FROM project WHERE slug = 'test-auki-water-tanks'`);
  await db?.end();
});

test('Find a place narrows the native list, selects a single match, and recovers from no match', async ({ page, context }) => {
  const problems = [];
  page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => { if (msg.type() === 'error') problems.push(`console: ${msg.text()}`); });
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: -8.7676, longitude: 160.7034, accuracy: 15 });

  await page.goto('/field/');
  await page.getByLabel('Email').fill('agent@example.org');
  await page.getByLabel('Password').fill('test-only-password');
  await page.getByLabel('6-digit code').fill('000000');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByLabel('Choose a 4-number PIN').fill('2580');
  await page.getByLabel('Type the PIN again').fill('2580');
  await page.getByRole('button', { name: 'Set PIN' }).click();
  await expect(page.locator('#sync-banner-text')).toHaveText('All synced ✓');

  await page.locator('#tabs a[data-tab=new]').click();
  await expect(page.getByRole('heading', { name: 'New entry' })).toBeVisible();
  const place = page.getByLabel('Project or business');
  const search = page.getByLabel('Find a place');
  const option = (name) => place.locator('option', { hasText: name });

  // ---------- "water": Auki Water Tanks stays, the rest hide ----------
  await search.fill('water');
  await expect(option('Auki Water Tanks')).not.toHaveAttribute('hidden', '');
  await expect(option('Auki Water Tanks')).toBeEnabled();
  await expect(option('Test School Literacy')).toHaveAttribute('hidden', '');
  // The Businesses group has no match, so it's hidden as a whole.
  await expect(place.locator('optgroup[label="Businesses"]')).toHaveAttribute('hidden', '');
  // Only one place matches, so it's chosen and the pillar follows.
  await expect(place).toHaveValue(/^p:\d+$/);
  await expect(place.locator('option:checked')).toHaveText('Auki Water Tanks');
  await expect(page.locator('#f-pillar')).toHaveText('Basic Needs');
  // And it can still be chosen by hand.
  await place.selectOption({ label: 'Auki Water Tanks' });

  // ---------- "zzz": message + Clear search ----------
  await search.fill('zzz');
  const status = page.locator('#f-filter-status');
  await expect(status).toContainText("No places match 'zzz'.");
  await expect(place.locator('optgroup:not([hidden])')).toHaveCount(0);
  await status.getByRole('button', { name: 'Clear search' }).click();
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();
  await expect(status).toBeEmpty();
  await expect(place.locator('option[hidden]')).toHaveCount(0);
  await expect(place.locator('optgroup[hidden]')).toHaveCount(0);
  await expect(option('Test School Literacy')).toBeEnabled();

  expect(problems).toEqual([]);
});
