// Screenshots for UI review, plus the first-load size (plan §6 budget).
// Takes home, new entry form, Coach and sync status at 360x740 (the target
// phone). Files go to SHOT_DIR (default test-results/screenshots), e.g.
//   SHOT_DIR=docs/screenshots/field-ui-polish/after npx playwright test screenshots
// It only clicks through screens, so it works on any version of the UI.
const fs = require('fs');
const path = require('path');
const { test, expect } = require('@playwright/test');

const OUT = process.env.SHOT_DIR || path.join('test-results', 'screenshots');

test.use({ viewport: { width: 360, height: 740 }, deviceScaleFactor: 1 });

test('field screens at 360x740, and first-load size', async ({ page, context }) => {
  fs.mkdirSync(OUT, { recursive: true });

  // ---------- first load: everything transferred until the service worker
  // has installed (page requests AND the worker's precache downloads) ----------
  const transferred = [];
  context.on('requestfinished', async (req) => {
    try {
      const s = await req.sizes();
      transferred.push({ url: new URL(req.url()).pathname, bytes: s.responseBodySize + s.responseHeadersSize });
    } catch { /* request gone */ }
  });
  await page.goto('/field/');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.waitForLoadState('networkidle');
  const total = transferred.reduce((n, r) => n + r.bytes, 0);
  fs.writeFileSync(path.join(OUT, 'first-load.json'), JSON.stringify({
    total_bytes: total, total_kb: Math.round(total / 1024), requests: transferred.length,
    largest: [...transferred].sort((a, b) => b.bytes - a.bytes).slice(0, 8),
  }, null, 2));
  expect(total).toBeLessThan(1024 * 1024); // plan §6: first load under 1 MB

  // ---------- sign in ----------
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: -9.4319, longitude: 159.9556, accuracy: 12 });
  await page.getByLabel('Email').fill('agent@example.org');
  await page.getByLabel('Password').fill('test-only-password');
  await page.getByLabel('6-digit code').fill('000000');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByLabel('Choose a 4-number PIN').fill('2580');
  await page.getByLabel('Type the PIN again').fill('2580');
  await page.getByRole('button', { name: 'Set PIN' }).click();
  await expect(page.locator('#sync-banner-text')).toHaveText('All synced ✓');
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: path.join(OUT, '1-home.png') });

  // ---------- new entry form ----------
  await page.locator('#tabs a[data-tab=new]').click();
  await expect(page.getByRole('heading', { name: 'New entry' })).toBeVisible();
  await expect(page.locator('#f-location')).toContainText('Location');
  // Which controls are cut by the sticky Save bar in the first view
  // (partly above it, partly under it). Recorded in layout.json for review,
  // not asserted: with a long form under a sticky bar, what gets cut
  // depends on the font, the place names and whether a place is chosen.
  const halfHidden = () => page.evaluate(() => {
    const barTop = document.querySelector('.save-bar').getBoundingClientRect().top;
    return [...document.querySelectorAll('main input, main select, main textarea, main button, main .chip, main .types label')]
      .filter((el) => el.offsetParent && !el.closest('.save-bar'))
      .map((el) => ({ el, r: el.getBoundingClientRect() }))
      .filter(({ r }) => r.top < barTop && r.bottom > barTop)
      .map(({ el, r }) => `${el.id || el.textContent.trim() || el.tagName} ${Math.round(r.top)}-${Math.round(r.bottom)} bar ${Math.round(barTop)}`);
  });
  const layout = { new_entry: await halfHidden() };
  await page.screenshot({ path: path.join(OUT, '2-new-entry.png') });
  await page.screenshot({ path: path.join(OUT, '2-new-entry-full.png'), fullPage: true });
  // With a place chosen: the one-line "pillar · place" summary appears.
  await page.getByLabel('Project or business').selectOption({ label: 'Test School Literacy' });
  await expect(page.locator('#f-place-summary')).toBeVisible();
  layout.place_chosen = await halfHidden();
  fs.writeFileSync(path.join(OUT, 'layout.json'), JSON.stringify({ cut_by_save_bar: layout }, null, 2));
  await page.screenshot({ path: path.join(OUT, '2b-place-chosen.png') });

  // ---------- Coach ----------
  await page.locator('#tabs a[data-tab=coach]').click();
  await expect(page.getByRole('heading', { name: 'Coach' })).toBeVisible();
  await page.screenshot({ path: path.join(OUT, '3-coach.png') });

  // ---------- sync status: an entry saved offline, waiting to send ----------
  await context.setOffline(true);
  await page.locator('#tabs a[data-tab=new]').click();
  await page.getByLabel('Project or business').selectOption({ label: 'Test School Literacy' });
  await page.getByLabel('Note', { exact: true }).fill('Reading circle with year 3.');
  await page.getByRole('button', { name: 'Save on this phone' }).click();
  await expect(page.getByRole('heading', { name: '✓ Saved on this phone' })).toBeVisible();
  await page.locator('#tabs a[data-tab=home]').click();
  await expect(page.locator('#sync-banner-text')).not.toHaveText('All synced ✓');
  await page.screenshot({ path: path.join(OUT, '4-sync-status.png') });
  await context.setOffline(false);
});
