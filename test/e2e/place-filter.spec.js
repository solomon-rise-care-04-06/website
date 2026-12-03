// "Search projects and businesses" on the entry form (field-ui-polish,
// reworded in field-entry-form-clarity): typing "water" leaves Auki Water
// Tanks selectable (and, as the only match, selects it); a search with 2+
// matches says so visibly; "zzz" shows the no-match message, and Clear
// search brings the list back. Business numbers list businesses only.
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

test('The search narrows the native list, selects a single match, and recovers from no match', async ({ page, context }) => {
  const problems = [];
  page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => { if (msg.type() === 'error') problems.push(`console: ${msg.text()}`); });
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: -8.7676, longitude: 160.7034, accuracy: 15 });

  await page.goto('/field/');
  await page.getByLabel('Email').fill('agent@example.org');
  await page.getByLabel('Password').fill('test-only-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByLabel('Choose a 4-number PIN').fill('2580');
  await page.getByLabel('Type the PIN again').fill('2580');
  await page.getByRole('button', { name: 'Set PIN' }).click();
  await expect(page.locator('#sync-banner-text')).toHaveText('All synced');

  await page.locator('#tabs a[data-tab=new]').click();
  await expect(page.getByRole('heading', { name: 'New entry' })).toBeVisible();
  const place = page.getByLabel('Project or business');
  const search = page.getByLabel('Search projects and businesses');
  const option = (name) => place.locator('option', { hasText: name });

  // ---------- "water": Auki Water Tanks stays, the rest hide ----------
  await search.fill('water');
  await expect(option('Auki Water Tanks')).not.toHaveAttribute('hidden', '');
  await expect(option('Auki Water Tanks')).toBeEnabled();
  await expect(option('Test School Literacy')).toHaveAttribute('hidden', '');
  // The Businesses group has no match, so it's hidden as a whole.
  await expect(place.locator('optgroup[label="Businesses"]')).toHaveAttribute('hidden', '');
  // Only one place matches, so it's chosen, the line says so, and the pillar follows.
  await expect(page.locator('#f-filter-status')).toHaveText('1 match — selected');
  await expect(place).toHaveValue(/^p:\d+$/);
  await expect(place.locator('option:checked')).toHaveText('Auki Water Tanks');
  await expect(page.locator('#f-pillar')).toHaveText('Basic Needs');
  // And it can still be chosen by hand.
  await place.selectOption({ label: 'Auki Water Tanks' });

  // ---------- "test": several matches, said VISIBLY, nothing auto-chosen ----------
  const status = page.locator('#f-filter-status');
  await place.selectOption('');
  await search.fill('test');
  await expect(status).toBeVisible();
  await expect(status).toHaveText(/^\d+ matches — choose one below$/);
  await expect(place).toHaveValue('');
  // The line sits between the search box and the list.
  const [sBox, stBox, pBox] = await Promise.all([search.boundingBox(), status.boundingBox(), place.boundingBox()]);
  expect(sBox.y < stBox.y && stBox.y < pBox.y).toBe(true);

  // ---------- "zzz": message + Clear search ----------
  await search.fill('zzz');
  await expect(status).toContainText('No matches. Check the spelling or clear the search.');
  await expect(place.locator('optgroup:not([hidden])')).toHaveCount(0);
  await status.getByRole('button', { name: 'Clear search' }).click();
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();
  await expect(status).toBeEmpty();
  await expect(place.locator('option[hidden]')).toHaveCount(0);
  await expect(place.locator('optgroup[hidden]')).toHaveCount(0);
  await expect(option('Test School Literacy')).toBeEnabled();

  // ---------- Business numbers: businesses only, with the hint ----------
  const hint = page.locator('#f-place-hint');
  await expect(hint).toBeHidden(); // a visit: both groups, no hint
  await place.selectOption({ label: 'Test School Literacy' });
  await page.locator('#f-type label', { hasText: 'Business numbers' }).click();
  await expect(hint).toBeVisible();
  await expect(hint).toHaveText('Choose the business these numbers are for.');
  await expect(place.locator('optgroup[label="Projects"]')).toHaveAttribute('hidden', '');
  await expect(place.locator('optgroup[label="Businesses"]')).not.toHaveAttribute('hidden', '');
  await expect(place).toHaveValue('');           // the project can't be the answer here
  await search.fill('literacy');                 // a project name finds nothing
  await expect(status).toContainText('No matches.');
  await search.fill('');
  // Back to a visit: both groups again, and the project chosen before comes back.
  await page.locator('#f-type label', { hasText: 'Visit' }).click();
  await expect(hint).toBeHidden();
  await expect(place.locator('optgroup[hidden]')).toHaveCount(0);
  await expect(place.locator('option:checked')).toHaveText('Test School Literacy');

  expect(problems).toEqual([]);
});
