// The entry form's one "Project or business" control (field-combobox-consent):
// a WAI-ARIA APG combobox with a listbox popup, at 360x740.
//   * tapping it opens every place, grouped under Projects and Businesses
//   * typing narrows it (every word, any order, accents ignored) and the
//     line under it says how many match
//   * tapping a name chooses it: the hidden #f-place-value the form saves
//     gets "p:<id>" / "b:<id>", the box shows the name, the list closes
//   * × empties it; Arrow keys, Enter and Escape work from the keyboard
//   * Business numbers list businesses only; archived places are hidden
//     except the one an existing entry already uses
// The matching rules themselves are unit-tested in test/field-client.test.js;
// the Coach "Record the commitment" prefill is checked in coach-cards.spec.js.
// Screenshots go to SHOT_DIR when it is set, e.g.
//   SHOT_DIR=docs/quality npx playwright test field-combobox
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Client } = require('pg');
const { test, expect } = require('@playwright/test');
const AxeBuilder = require('@axe-core/playwright').default;

const SHOT_DIR = process.env.SHOT_DIR;
test.use({ viewport: { width: 360, height: 740 }, deviceScaleFactor: 1 });

let db;
let oldReefId;
test.beforeAll(async () => {
  db = new Client({ connectionString: process.env.DATABASE_URL_TEST });
  await db.connect();
  // Removed in afterAll: other tests count the places in the test DB.
  await db.query(
    `INSERT INTO project (pillar_id, name, slug, latitude, longitude, status)
     VALUES ((SELECT pillar_id FROM pillar WHERE slug = 'basic-needs'), 'Auki Water Tanks', 'test-auki-water-tanks', -8.7676, 160.7034, 'active')
     ON CONFLICT (slug) DO NOTHING`);
  // An archived project: never offered for a new entry.
  await db.query(
    `INSERT INTO project (pillar_id, name, slug, latitude, longitude, status)
     VALUES ((SELECT pillar_id FROM pillar WHERE slug = 'education'), 'Test Old Reef Project', 'test-old-reef-project', -9.4, 159.9, 'closed')
     ON CONFLICT (slug) DO NOTHING`);
  oldReefId = (await db.query(`SELECT project_id FROM project WHERE slug = 'test-old-reef-project'`)).rows[0].project_id;
});
test.afterAll(async () => {
  await db?.query(`DELETE FROM project WHERE slug IN ('test-auki-water-tanks', 'test-old-reef-project')`);
  await db?.end();
});

async function signInAndOpenForm(page, context) {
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
  await expect(page.getByRole('heading', { name: 'New entry', level: 1 })).toBeVisible();
}

// The place card at the top of the screen, tab bar hidden for the picture.
async function shot(page, name) {
  if (!SHOT_DIR) return;
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  await page.evaluate(() => {
    document.getElementById('tabs').style.visibility = 'hidden';
    document.getElementById('fc-place').scrollIntoView({ block: 'start' });
  });
  await page.screenshot({ path: path.join(SHOT_DIR, name) });
  await page.evaluate(() => { document.getElementById('tabs').style.visibility = ''; });
}

const texts = async (loc) => (await loc.allTextContents()).sort();

test('the combobox opens grouped, filters, chooses, clears, and works from the keyboard', async ({ page, context }) => {
  const problems = [];
  page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => { if (msg.type() === 'error') problems.push(`console: ${msg.text()}`); });
  // Also: no network calls from the combobox (it works offline).
  const calls = [];
  await signInAndOpenForm(page, context);
  page.on('request', (r) => { if (r.url().includes('/field/api/')) calls.push(r.url()); });
  await page.evaluate(() => document.fonts.ready);

  const box = page.getByRole('combobox', { name: 'Project or business' });
  const list = page.getByRole('listbox', { name: 'Projects and businesses' });
  const projects = list.getByRole('group', { name: 'Projects' });
  const businesses = list.getByRole('group', { name: 'Businesses' });
  const value = page.locator('#f-place-value');
  const status = page.locator('#f-filter-status');
  const visibleOptions = list.locator('[role=option]:visible');

  // ---------- closed: one control, no separate search box or <select> ----------
  await expect(page.getByLabel('Search projects and businesses')).toHaveCount(0);
  await expect(page.locator('form select#f-place, form select[aria-describedby~="f-place-summary"]')).toHaveCount(0);
  await expect(box).toHaveAttribute('aria-expanded', 'false');
  await expect(box).toHaveAttribute('aria-controls', 'f-place-list');
  await expect(box).toHaveAttribute('aria-autocomplete', 'list');
  await expect(list).toBeHidden();
  await expect(value).toHaveValue('');
  await shot(page, 'field-combobox-closed-360.png');

  // ---------- tap: the full list, grouped, with headings ----------
  await box.click();
  await expect(box).toHaveAttribute('aria-expanded', 'true');
  await expect(list).toBeVisible();
  await expect(list.locator('.combo-group-label')).toHaveText(['Projects', 'Businesses']);
  expect(await texts(projects.getByRole('option'))).toEqual(['Auki Water Tanks', 'Test Market Vendors', 'Test School Literacy']);
  expect(await texts(businesses.getByRole('option'))).toEqual(['Test Bakery (Test Market Vendors)', 'Test Sewing Group (Test Market Vendors)']);
  // Archived: not offered for a new entry.
  await expect(list.getByRole('option', { name: 'Test Old Reef Project' })).toHaveCount(0);
  await expect(status).toBeEmpty();
  // Sizes at 360px: 48px rows, the list inside the screen, nothing sideways.
  const sizes = await page.evaluate(() => {
    const l = document.getElementById('f-place-list');
    return {
      scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth,
      listH: l.getBoundingClientRect().height, overflowY: getComputedStyle(l).overflowY,
      boxH: document.getElementById('f-place').getBoundingClientRect().height,
      small: [...l.querySelectorAll('[role=option]')].map((o) => o.getBoundingClientRect().height).filter((h) => h < 48),
      buttons: [...document.querySelectorAll('.combo-btn')].filter((b) => !b.hidden).map((b) => b.getBoundingClientRect().height),
    };
  });
  expect(sizes.scrollWidth).toBeLessThanOrEqual(sizes.innerWidth);
  expect(sizes.listH).toBeLessThan(740);
  expect(sizes.overflowY).toBe('auto');
  expect(sizes.boxH).toBeGreaterThanOrEqual(48);
  expect(sizes.small).toEqual([]);
  for (const h of sizes.buttons) expect(h).toBeGreaterThanOrEqual(48);
  await shot(page, 'field-combobox-open-360.png');

  // ---------- typing filters ----------
  await box.fill('water');
  await expect(visibleOptions).toHaveText(['Auki Water Tanks']);
  await expect(businesses).toBeHidden(); // a group with no match hides, heading and all
  await expect(status).toHaveText('1 match');
  await expect(status).toHaveAttribute('role', 'status'); // TalkBack hears it
  await expect(value).toHaveValue(''); // typing never chooses
  await box.fill('tánks áuki'); // every word, any order, accents ignored
  await expect(visibleOptions).toHaveText(['Auki Water Tanks']);
  await box.fill('test');
  await expect(status).toHaveText('4 matches');
  await expect(projects).toBeVisible();
  await expect(businesses).toBeVisible();
  await shot(page, 'field-combobox-filtered-360.png');
  await box.fill('zzz');
  await expect(status).toHaveText('No matches. Check the spelling or clear the search.');
  await expect(visibleOptions).toHaveCount(0);

  // ---------- tap an option: chosen, list closed, name shown ----------
  await box.fill('auki');
  await list.getByRole('option', { name: 'Auki Water Tanks' }).click();
  await expect(list).toBeHidden();
  await expect(box).toHaveAttribute('aria-expanded', 'false');
  await expect(box).toHaveValue('Auki Water Tanks');
  await expect(box).toBeFocused();
  await expect(value).toHaveValue(/^p:\d+$/);
  await expect(status).toBeEmpty();
  await expect(page.locator('#f-place-summary')).toHaveText('Basic Needs · Auki Water Tanks');
  await expect(page.locator('#f-location')).toBeVisible(); // the location chip stays
  // Tapping again shows everything, not just the chosen name.
  await box.click();
  await expect(visibleOptions).toHaveCount(5);
  await box.press('Escape');
  await expect(list).toBeHidden();
  await expect(value).toHaveValue(/^p:\d+$/); // Escape on the open list keeps the choice

  // ---------- × clears ----------
  await page.getByRole('button', { name: 'Clear the place' }).click();
  await expect(box).toHaveValue('');
  await expect(value).toHaveValue('');
  await expect(page.locator('#f-place-summary')).toBeHidden();
  await expect(box).toBeFocused();
  await expect(page.getByRole('button', { name: 'Clear the place' })).toBeHidden();

  // ---------- keyboard: Arrow, Enter, Escape ----------
  await box.press('ArrowDown');
  await expect(box).toHaveAttribute('aria-expanded', 'true');
  const first = visibleOptions.nth(0);
  const second = visibleOptions.nth(1);
  await expect(box).toHaveAttribute('aria-activedescendant', await first.getAttribute('id'));
  await expect(first).toHaveAttribute('aria-selected', 'true');
  await box.press('ArrowDown');
  await expect(box).toHaveAttribute('aria-activedescendant', await second.getAttribute('id'));
  await expect(first).toHaveAttribute('aria-selected', 'false');
  await box.press('ArrowUp');
  await expect(box).toHaveAttribute('aria-activedescendant', await first.getAttribute('id'));
  const firstName = await first.textContent();
  await box.press('Enter');
  await expect(list).toBeHidden();
  await expect(box).toHaveValue(firstName);
  await expect(value).not.toHaveValue('');
  await expect(box).not.toHaveAttribute('aria-activedescendant', /.+/);
  await expect(page.getByRole('heading', { name: 'New entry', level: 1 })).toBeVisible(); // Enter didn't submit
  // Escape with the list closed empties the box (APG).
  await box.press('Escape');
  await expect(box).toHaveValue('');
  await expect(value).toHaveValue('');
  // Type, arrow, Enter.
  await box.pressSequentially('bak');
  await box.press('ArrowDown');
  await box.press('Enter');
  await expect(box).toHaveValue('Test Bakery (Test Market Vendors)');
  await expect(value).toHaveValue(/^b:\d+$/);
  // Escape on an open list closes it and keeps the choice.
  await box.press('ArrowDown');
  await expect(list).toBeVisible();
  await box.press('Escape');
  await expect(list).toBeHidden();
  await expect(box).toHaveValue('Test Bakery (Test Market Vendors)');
  // Tab away closes it too.
  await box.press('ArrowDown');
  await box.press('Tab');
  await expect(list).toBeHidden();

  // ---------- Business numbers: businesses only ----------
  await box.click();
  await list.getByRole('option', { name: 'Test School Literacy' }).click();
  await page.locator('#f-type label', { hasText: 'Business numbers' }).click();
  await expect(page.locator('#f-place-hint')).toHaveText('Choose the business these numbers are for.');
  await expect(value).toHaveValue('');  // the project can't be the answer here
  await expect(box).toHaveValue('');
  await box.click();
  await expect(projects).toBeHidden();
  await expect(visibleOptions).toHaveText(['Test Bakery (Test Market Vendors)', 'Test Sewing Group (Test Market Vendors)']);
  await box.fill('literacy'); // a project name finds nothing
  await expect(status).toContainText('No matches.');
  await box.fill('');
  await box.press('Escape');
  // Back to a visit: both groups again, and the project chosen before comes back.
  await page.locator('#f-type label', { hasText: 'Visit' }).click();
  await expect(box).toHaveValue('Test School Literacy');
  await expect(value).toHaveValue(/^p:\d+$/);
  await box.click();
  await expect(projects).toBeVisible();
  await expect(businesses).toBeVisible();

  // axe on the form with the list open.
  const res = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).include('form').analyze();
  expect(res.violations.map((v) => `${v.id} (${v.nodes.map((n) => n.target.join(' ')).join(', ')})`)).toEqual([]);

  expect(calls).toEqual([]);
  expect(problems).toEqual([]);
});

test('an archived place stays on the entry that already uses it', async ({ page, context }) => {
  await signInAndOpenForm(page, context);
  // Offline, so this hand-made entry stays on the phone.
  await context.setOffline(true);
  const entryId = crypto.randomUUID();
  await page.evaluate(async ({ entryId, projectId }) => {
    const store = await import('/field/js/db.js');
    const [user] = await (await store.db()).getAll('users');
    const now = new Date().toISOString();
    await store.saveEntryBundle({
      entry: {
        entry_id: entryId, user_id: user.user_id, entry_type: 'visit', project_id: projectId, business_id: null,
        entry_date: now.slice(0, 10), people_served: null, latitude: null, longitude: null, gps_accuracy_m: null,
        location_source: 'project_default', note: 'Before the project closed', recorded_at: now, metrics: null, story: null,
        photo_ids: [], base_version: 0, sync_state: 'local', server_status: { status: 'pending', note: null }, updated_local_at: now,
      },
      photos: [], consents: [],
    });
  }, { entryId, projectId: oldReefId });
  await page.evaluate((id) => { location.hash = `#/entry/${id}/edit`; }, entryId);
  await expect(page.getByRole('heading', { name: 'Edit entry', level: 1 })).toBeVisible();
  const box = page.getByRole('combobox', { name: 'Project or business' });
  await expect(box).toHaveValue('Test Old Reef Project');
  await expect(page.locator('#f-place-value')).toHaveValue(`p:${oldReefId}`);
  await box.click();
  await expect(page.getByRole('listbox').getByRole('option', { name: 'Test Old Reef Project' })).toBeVisible();
});
