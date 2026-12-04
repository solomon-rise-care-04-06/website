// The entry form after field-entry-form-clarity, on the target phone
// (360x740): the type comes first, then "Which project or business?" (one
// combobox since field-combobox-consent);
// the card headings read in that order (TalkBack's heading list); nothing
// scrolls sideways; every control is at least 48px tall; axe finds nothing,
// for a Visit and for Business numbers (businesses only, with the hint).
// Screenshots go to SHOT_DIR when it is set, e.g.
//   SHOT_DIR=docs/quality npx playwright test entry-form-clarity
const fs = require('fs');
const path = require('path');
const { test, expect } = require('@playwright/test');
const AxeBuilder = require('@axe-core/playwright').default;

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const SHOT_DIR = process.env.SHOT_DIR;

test.use({ viewport: { width: 360, height: 740 }, deviceScaleFactor: 1 });

// The visible card headings, top to bottom: what TalkBack's heading
// navigation walks through.
const headings = (page) => page.locator('form .form-card:visible > h2').allTextContents();

async function fitsAndTaps(page, label) {
  const { scrollWidth, innerWidth } = await page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth }));
  expect(scrollWidth, `${label}: sideways scroll`).toBeLessThanOrEqual(innerWidth);
  // Everything a thumb presses: the type tiles, buttons, the place box and
  // its options, and the other text inputs. (The radios themselves are 1px
  // and hidden; their tile label is the target.)
  const small = await page.evaluate(() => [...document.querySelectorAll(
    'form .types label, form button, form select, form input:not([type=radio]):not([type=file]):not([type=hidden]), form textarea, form [role=option]')]
    .filter((el) => el.offsetParent !== null)
    .map((el) => ({ what: el.id || el.textContent.trim().slice(0, 30) || el.tagName, h: Math.round(el.getBoundingClientRect().height) }))
    .filter((x) => x.h < 48));
  expect(small, `${label}: targets under 48px`).toEqual([]);
}

// A full-page capture pins the fixed tab bar halfway down the long form,
// over the place card. Hide it for the picture only (after the checks).
async function shot(page, name) {
  if (!SHOT_DIR) return;
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  // Through the CSSOM: the app's CSP (style-src 'self') blocks a <style> tag.
  const tabs = (v) => page.evaluate((vis) => { document.getElementById('tabs').style.visibility = vis; }, v);
  await tabs('hidden');
  await page.evaluate(() => window.scrollTo(0, 0)); // else the sticky header lands mid-picture
  await page.screenshot({ path: path.join(SHOT_DIR, name), fullPage: true });
  await tabs('');
}

async function axe(page, label) {
  const res = await new AxeBuilder({ page }).withTags(TAGS).include('form').analyze();
  return res.violations.map((v) => `${label}: ${v.id} (${v.nodes.map((n) => n.target.join(' ')).join(', ')})`);
}

test('entry form: order, one place control, business numbers list businesses only, at 360px', async ({ page, context }) => {
  const problems = [];
  page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: -9.4319, longitude: 159.9556, accuracy: 78 });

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
  await expect(page.getByRole('radio', { name: 'Visit' })).toBeChecked(); // still the default
  await expect(page.locator('#f-location')).toHaveText(/^Your location saved \(±78 m\)/);
  await page.evaluate(() => document.fonts.ready);

  // ---------- Visit ----------
  expect(await headings(page)).toEqual(['What happened', 'Which project or business?', 'Photos and consent', 'Note']);
  await expect(page.locator('#fc-place + .srca-help')).toHaveText('Every entry is about one SRCA project or business.');
  await expect(page.locator('#f-place-hint')).toBeHidden();
  const box = page.getByRole('combobox', { name: 'Project or business' });
  const list = page.getByRole('listbox', { name: 'Projects and businesses' });
  await box.fill('test');
  await expect(page.locator('#f-filter-status')).toHaveText(/^\d+ matches$/);
  await expect(list).toBeVisible();
  await fitsAndTaps(page, 'visit');
  const violations = await axe(page, 'visit');
  await shot(page, 'field-entry-form-visit-360.png');
  await box.fill('');
  await box.press('Escape');

  // ---------- Business numbers ----------
  await page.locator('#f-type label', { hasText: 'Business numbers' }).click();
  expect(await headings(page)).toEqual(['What happened', 'Which project or business?', 'Numbers', 'Photos and consent', 'Note']);
  await expect(page.locator('#f-place-hint')).toHaveText('Choose the business these numbers are for.');
  await box.click();
  await expect(list.getByRole('group', { name: 'Projects' })).toBeHidden();
  await list.getByRole('option', { name: 'Test Bakery (Test Market Vendors)' }).click();
  await expect(box).toHaveValue('Test Bakery (Test Market Vendors)');
  await fitsAndTaps(page, 'business numbers');
  violations.push(...await axe(page, 'business numbers'));
  await shot(page, 'field-entry-form-business-numbers-360.png');

  expect(violations).toEqual([]);
  expect(problems).toEqual([]);
});
