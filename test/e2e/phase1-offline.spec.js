// Phase 1 checkpoint, automated (plan §9): "in airplane mode I can create
// entries with photos and they survive closing the app."
//
// 1. sign in + set PIN (online), let the first sync download the places
// 2. go offline (context.setOffline = airplane mode)
// 3. make one entry of each of the 4 types, two of them with photos, one
//    photo with a person's consent
// 4. "close the app": reload with no network, so only the service worker's
//    cache and IndexedDB are left
// 5. unlock with the PIN and check all 4 entries and both photos are there
const path = require('path');
const { test, expect } = require('@playwright/test');

const FIX = path.join(__dirname, '..', 'fixtures');

test('records all 4 entry types offline and keeps them after the app is closed', async ({ page, context }) => {
  // Any JS error or CSP violation fails the test: the strict CSP would
  // silently break features otherwise.
  const problems = [];
  page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') problems.push(`console: ${msg.text()}`);
  });

  // One web font only (plan §6): the 31 KB Nunito Sans woff2. Fail on any
  // other font request, above all the 113 KB .ttf.
  const fontRequests = [];
  page.on('request', (r) => { if (r.resourceType() === 'font' || r.url().includes('/fonts/')) fontRequests.push(r.url()); });

  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: -9.4319, longitude: 159.9556, accuracy: 12 });

  // ---------- 1. sign in, set PIN ----------
  await page.goto('/field/');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  // Styles come from the shared tokens: a hunter-green button on cream,
  // in Nunito Sans (the site's font) with the system font as fallback.
  await expect(page.getByRole('button', { name: 'Sign in' })).toHaveCSS('background-color', 'rgb(33, 91, 51)');
  await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(251, 250, 242)');
  expect(await page.evaluate(() => getComputedStyle(document.body).fontFamily)).toMatch(/^"?Nunito Sans"?,/);
  await page.getByLabel('Email').fill('agent@example.org');
  await page.getByLabel('Password').fill('test-only-password');
  // Field agents without an authenticator leave the code empty (MFA is
  // recommended, not required, for them; admins always need it).
  const code = page.getByLabel('Authenticator code (only if you set one up)');
  await expect(code).toBeVisible();
  await expect(code).not.toHaveAttribute('required', /.*/);
  await page.getByRole('button', { name: 'Sign in' }).click();

  await page.getByLabel('Choose a 4-number PIN').fill('2580');
  await page.getByLabel('Type the PIN again').fill('2580');
  await page.getByRole('button', { name: 'Set PIN' }).click();

  await expect(page.getByRole('heading', { name: /Hello, Test/ })).toBeVisible();
  // First sync (bootstrap) downloads projects and businesses.
  await expect(page.locator('#sync-banner-text')).toHaveText('All synced ✓');
  // The service worker must control the page before we go offline,
  // otherwise the reload in step 4 has nothing to serve it.
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);

  // 48px targets (plan §4) on Ash's srca-button with the phone override.
  const small = await page.evaluate(() => [...document.querySelectorAll('button, a.srca-button')]
    .filter((b) => b.offsetParent && b.getBoundingClientRect().height < 48).map((b) => b.textContent));
  expect(small).toEqual([]);

  // ---------- 2. airplane mode ----------
  await context.setOffline(true);
  await expect(page.locator('#net')).toHaveText('No signal');

  // ---------- 3a. visit with a photo, no people ----------
  await page.getByRole('link', { name: '＋ New entry' }).click();
  await expect(page.getByRole('heading', { name: 'New entry' })).toBeVisible();
  // No project/pillar line until a place is chosen.
  await expect(page.locator('#f-place-summary')).toBeHidden();
  await page.getByLabel('Project or business').selectOption({ label: 'Test School Literacy' });
  await expect(page.locator('#f-place-summary')).toHaveText('Education · Test School Literacy');
  await expect(page.locator('#f-pillar')).toHaveText('Education');
  await expect(page.locator('#f-project')).toHaveText('Test School Literacy');
  await expect(page.locator('#f-location')).toContainText('Location ±12 m');
  await page.getByLabel('Note', { exact: true }).fill('Reading circle with year 3.');
  await page.locator('input[type=file][capture]').setInputFiles(path.join(FIX, 'photo-4mb.jpg'));
  await page.getByLabel('Photo 1 caption').fill('Children reading under the tree');
  await page.getByRole('group', { name: 'Are there people in this photo?' }).getByLabel('No').check();
  await page.getByRole('button', { name: 'Save on this phone' }).click();
  await expect(page.getByRole('heading', { name: '✓ Saved on this phone' })).toBeVisible();

  // ---------- 3b. "Add another here": people served ----------
  await page.getByRole('button', { name: 'Add another here' }).click();
  await expect(page.getByLabel('Project or business')).toHaveValue(/^p:\d+$/); // place kept
  await page.locator('#f-type').getByText('People served', { exact: true }).click();
  await page.getByLabel('Total people served (required)').fill('34');
  await page.getByRole('button', { name: 'Save on this phone' }).click();
  await expect(page.getByRole('heading', { name: '✓ Saved on this phone' })).toBeVisible();
  await page.getByRole('link', { name: 'Done' }).click();

  // ---------- 3c. business numbers + photo WITH a person (consent) ----------
  await page.getByRole('link', { name: '＋ New entry' }).click();
  await page.locator('#f-type').getByText('Business numbers', { exact: true }).click();
  // The search box narrows the one list; picking the business fills in its project.
  await page.getByLabel('Find a place').fill('bak');
  await page.getByLabel('Project or business').selectOption({ label: 'Test Bakery (Test Market Vendors)' });
  await expect(page.locator('#f-project')).toHaveText('Test Bakery · Test Market Vendors');
  await expect(page.locator('#f-pillar')).toHaveText('Job Creation');
  await page.getByLabel('Month these numbers cover').fill('2026-11');
  await page.getByLabel('Employees').fill('6');
  await page.getByLabel('Revenue (SBD)').fill('5200');
  await page.locator('input[type=file][capture]').setInputFiles(path.join(FIX, 'photo-portrait-exif.jpg'));
  await page.getByLabel('Photo 1 caption').fill('Baker at the oven');
  await page.getByRole('group', { name: 'Are there people in this photo?' }).getByLabel('Yes').check();
  const dialog = page.getByRole('dialog', { name: 'Who is in this photo?' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Their name').fill('Mere Tagini');
  await dialog.getByLabel('Said yes out loud').check();
  await dialog.getByLabel('OK to show on the SRCA website?').check();
  await dialog.getByRole('button', { name: 'Add this person' }).click();
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByText('With consent: Mere Tagini')).toBeVisible();
  await page.getByRole('button', { name: 'Save on this phone' }).click();
  await expect(page.getByRole('heading', { name: '✓ Saved on this phone' })).toBeVisible();
  await page.getByRole('link', { name: 'Done' }).click();

  // ---------- 3d. story ----------
  await page.getByRole('link', { name: '＋ New entry' }).click();
  await page.locator('#f-type').getByText('Story', { exact: true }).click();
  await page.getByLabel('Project or business').selectOption({ label: 'Test School Literacy' });
  await page.getByLabel('Story title').fill('A new reading corner');
  await page.getByLabel('The story', { exact: true }).fill('The school built shelves from old pallets.');
  await page.getByRole('button', { name: 'Save on this phone' }).click();
  await expect(page.getByRole('heading', { name: '✓ Saved on this phone' })).toBeVisible();
  await page.getByRole('link', { name: 'Done' }).click();

  await expect(page.locator('#sync-banner-text')).toHaveText('4 entries and 2 photos waiting · No signal');

  // ---------- 4. close the app, still offline ----------
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Hello, Test Field Agent' })).toBeVisible();
  // Offline, the shared /css/ files can only come from the SW precache.
  await expect(page.getByRole('button', { name: 'Unlock' })).toHaveCSS('background-color', 'rgb(33, 91, 51)');
  await page.getByLabel('PIN', { exact: true }).fill('2580');
  await page.getByRole('button', { name: 'Unlock' }).click();

  // ---------- 5. everything is still there ----------
  await expect(page.locator('.entry-list li')).toHaveCount(4);
  await expect(page.locator('.entry-list .pill', { hasText: 'On this phone' })).toHaveCount(4);
  await expect(page.locator('#sync-banner-text')).toHaveText('4 entries and 2 photos waiting · No signal');

  // Photo budget (plan §3.4/§6): long edge at most 1600 px, at most 500 KB,
  // portrait stays upright; and the consent was saved with the entry.
  // The fixtures are random noise (worst case for JPEG), so photo.js has to
  // step the size below 1600 to get under 500 KB; real photos stay at 1600.
  const stored = await page.evaluate(async () => {
    const open = indexedDB.open('srca-field');
    const d = await new Promise((res, rej) => { open.onsuccess = () => res(open.result); open.onerror = rej; });
    const all = (store) => new Promise((res) => { const r = d.transaction(store).objectStore(store).getAll(); r.onsuccess = () => res(r.result); });
    const photos = await all('photos');
    const consents = await all('consents');
    return {
      photos: photos.map((p) => ({ w: p.width_px, h: p.height_px, bytes: p.blob.size, thumb: p.thumb.size, state: p.upload_state, sha: p.sha256.length })),
      consents: consents.map((c) => ({ name: c.person_name, web: c.allow_website, synced: c.synced })),
      bizEntry: await all('entries').then((es) => es.find((e) => e.entry_type === 'business_metrics')),
      bakery: await new Promise((res) => { const r = d.transaction('ref').objectStore('ref').get('businesses'); r.onsuccess = () => res(r.result.items.find((b) => b.name === 'Test Bakery')); }),
    };
  });
  expect(stored.photos).toHaveLength(2);
  for (const p of stored.photos) {
    expect(Math.max(p.w, p.h)).toBeLessThanOrEqual(1600);
    expect(Math.max(p.w, p.h)).toBeGreaterThanOrEqual(800);
    expect(p.bytes).toBeLessThanOrEqual(500 * 1024);
    expect(p.state).toBe('waiting');
    expect(p.sha).toBe(64);
  }
  expect(stored.photos.some((p) => p.h > p.w)).toBe(true); // portrait fixture stayed portrait
  expect(stored.consents).toEqual([{ name: 'Mere Tagini', web: true, synced: false }]);
  // Business picked -> business_id only; the entry stores no project
  // (schema CHECK entry_project_or_business).
  expect(stored.bizEntry.business_id).toBe(stored.bakery.business_id);
  expect(stored.bizEntry.project_id).toBeNull();

  // Opening an entry works offline too.
  await page.locator('.entry-list a', { hasText: 'Business numbers' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Business numbers' })).toBeVisible();
  await expect(page.getByText('People: Mere Tagini')).toBeVisible();

  expect(problems).toEqual([]);
  // The woff2 may be requested more than once (page, worker precache, and
  // from the cache after the offline reload), but never any other font.
  expect(fontRequests.length).toBeGreaterThan(0);
  expect(fontRequests.filter((u) => !u.endsWith('/fonts/NunitoSans-300-350.woff2'))).toEqual([]);
});
