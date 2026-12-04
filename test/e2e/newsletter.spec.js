// Newsletter, through the real forms in the browser: an editor makes a
// draft for a period, chooses a cover, edits it, adds a source, and publishes it.
// The issue appears
// on /news and /news/<slug> (under 1 MB on first load, readable on Slow 3G);
// then the editor hides it and it's gone from both.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');
const { Client } = require('pg');
const { test, expect } = require('@playwright/test');
const { createStaffSession } = require('../helpers/staff-session');

test.use({ viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: false });

const STAMP = Date.now();
const AGENT = `news-agent-${STAMP}@example.org`;
const UPLOAD_DIR = path.join(os.tmpdir(), 'srca-e2e-uploads');   // playwright.config.js
const START = '2025-04-01';
const END = '2025-04-14';
const SLUG = `${START}-to-${END}`;
let db;
const ids = {};

test.beforeAll(async () => {
  db = new Client({ connectionString: process.env.DATABASE_URL_TEST });
  await db.connect();
  const { rows: [agent] } = await db.query(`INSERT INTO app_user (email, full_name, role) VALUES ($1, 'News Agent', 'field') RETURNING user_id`, [AGENT]);
  const { rows: [school] } = await db.query(`SELECT project_id FROM project WHERE slug = 'test-school-literacy'`);
  ids.entry = crypto.randomUUID();
  await db.query(
    `INSERT INTO field_entry (entry_id, project_id, entry_type, entry_date, people_served, latitude, longitude, recorded_by, recorded_at,
                              review_status, feature_in_newsletter)
     VALUES ($1, $2, 'visit', '2025-04-03', 12, -9.433, 159.95, $3, now(), 'approved', true)`, [ids.entry, school.project_id, agent.user_id]);
  ids.extraSource = crypto.randomUUID();
  await db.query(
    `INSERT INTO field_entry (entry_id, project_id, entry_type, entry_date, latitude, longitude, recorded_by, recorded_at, review_status)
     VALUES ($1, $2, 'story', '2025-04-05', -9.433, 159.95, $3, now(), 'approved')`, [ids.extraSource, school.project_id, agent.user_id]);
  // A 1024 px JPEG at the web size, like lib/storage.js makes. Random noise
  // compresses far worse than a real photo, so the page-weight check below
  // is stricter than real life.
  ids.photo = crypto.randomUUID();
  const file = path.join(UPLOAD_DIR, 'photos', 'web', `${ids.photo}.jpg`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await sharp(crypto.randomBytes(1024 * 768 * 3), { raw: { width: 1024, height: 768, channels: 3 } }).jpeg({ quality: 80 }).toFile(file);
  ids.photoBytes = fs.statSync(file).size;
  await db.query(`INSERT INTO photo (photo_id, entry_id, s3_key, has_people, alt_text, width_px, height_px, upload_status)
                  VALUES ($1, $2, $3, false, 'Shelves of new library books', 1600, 1200, 'uploaded')`, [ids.photo, ids.entry, `photos/original/${ids.photo}.jpg`]);
  const consent = crypto.randomUUID();
  await db.query(`INSERT INTO consent_record (consent_id, person_name, method, allow_website, allow_newsletter, given_at, recorded_by)
                  VALUES ($1, 'Lily Teaiwa', 'verbal', true, true, now(), $2)`, [consent, agent.user_id]);
  ids.story = crypto.randomUUID();
  await db.query(`INSERT INTO story (story_id, entry_id, title, body, status) VALUES ($1, $2, 'A library that opens every day', 'Lily Teaiwa opens the library each afternoon.', 'published')`,
    [ids.story, ids.entry]);
  await db.query(`INSERT INTO story_consent (story_id, consent_id) VALUES ($1, $2)`, [ids.story, consent]);
});

test.afterAll(async () => {
  await db.query(`DELETE FROM newsletter WHERE period_start = $1 AND period_end = $2`, [START, END]);
  await db?.end();
});

test('choose a cover, edit a draft, add a source, publish to /news, then hide it', async ({ page, context, browser, browserName }) => {
  const problems = [];
  page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => { if (msg.type() === 'error') problems.push(`console: ${msg.text()}`); });

  const { rows: [editor] } = await db.query(`SELECT user_id FROM app_user WHERE email = 'editor@example.org'`);
  const staff = await createStaffSession(db, { id: editor.user_id, role: 'editor' }, 'e2e-only-secret');
  await context.addCookies([{ name: staff.name, value: encodeURIComponent(staff.value), domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);

  // ---------- New draft, from the link in the staff navigation ----------
  // The staff navigation still fits on one row at 1280 px (#32), checked as
  // an Admin, who sees the most: since the grouped nav (Dec 2026) that is 8
  // top-level items in Ash's header (#75): Overview, Goals, Inquiries, Uni projects and
  // Site content links and the Field work, Communications and
  // Administration menus. Newsletter is under Communications.
  const { rows: [adminUser] } = await db.query(
    `INSERT INTO app_user (email, full_name, role) VALUES ($1, 'News Admin', 'admin') RETURNING user_id`, [`news-admin-${STAMP}@example.org`]);
  const adminSession = await createStaffSession(db, { id: adminUser.user_id, role: 'admin' }, 'e2e-only-secret');
  const adminContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await adminContext.addCookies([{ name: adminSession.name, value: encodeURIComponent(adminSession.value), domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);
  const adminPage = await adminContext.newPage();
  await adminPage.goto('/admin/newsletters');
  const navTop = adminPage.getByRole('navigation', { name: 'Staff navigation' }).locator(':scope > a, :scope > details > summary');
  await expect(navTop).toHaveCount(8);
  await expect(adminPage.getByRole('navigation', { name: 'Staff navigation' }).locator(':scope > details > summary', { hasText: 'Communications' })).toBeVisible();
  const navTops = await navTop.evaluateAll((items) => [...new Set(items.map((a) => Math.round(a.getBoundingClientRect().top)))]);
  expect(navTops).toHaveLength(1);
  await adminContext.close();

  await page.goto('/admin/review');
  await page.getByRole('navigation', { name: 'Staff navigation' }).locator('summary', { hasText: 'Communications' }).click();
  await page.getByRole('navigation', { name: 'Staff navigation' }).getByRole('link', { name: 'Newsletter', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Newsletter' })).toBeVisible();
  await page.getByLabel('Period start').fill(START);
  await page.getByLabel('Period end').fill(END);
  await page.getByRole('button', { name: 'New draft' }).click();
  await expect(page.getByRole('heading', { level: 1, name: /^Draft: / })).toBeVisible();
  await expect(page.getByRole('status')).toContainText('Draft created');
  const draftUrl = page.url();
  const { rows: [n] } = await db.query(`SELECT newsletter_id, status FROM newsletter WHERE period_start = $1 AND period_end = $2`, [START, END]);
  expect(n.status).toBe('draft');

  // Every figure links to its source entry.
  const figures = page.getByRole('table', { name: /Computed from approved field entries/ });
  await expect(figures.getByRole('row', { name: /People served: Education/ })).toContainText('12');
  await expect(figures.getByRole('link').first()).toHaveAttribute('href', `/admin/review/${ids.entry}`);

  const picker = page.getByRole('region', { name: 'Cover photo' });
  await picker.getByRole('radio', { name: /Shelves of new library books/ }).check();
  await picker.getByRole('button', { name: 'Set cover photo' }).click();
  await expect(page.getByRole('status')).toContainText('Cover photo saved');
  const body = page.getByLabel('Text', { exact: true });
  expect(await body.inputValue()).toMatch(new RegExp(`^<p>\\{photo:${ids.photo}\\}</p>`));

  // ---------- Edit and save ----------
  await page.getByLabel('Subject').fill('April at the school library');
  await page.getByLabel('Summary').fill('');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByRole('button', { name: 'Approve and publish to /news' })).toBeDisabled();
  await expect(page.getByRole('list', { name: 'Publishing checklist' })).toContainText('Summary (1–300 characters) · Needed');
  await page.getByLabel('Summary').fill('Reading every afternoon, and new books on the shelves.');
  await body.fill(`${await body.inputValue()}\n<p>Thank you to everyone who makes this possible.</p>`);
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByRole('status')).toContainText('Draft saved');
  const preview = page.locator('.newsletter-preview');
  await expect(preview).toContainText('Thank you to everyone who makes this possible.');
  await expect(preview).toContainText('A library that opens every day');
  await expect(preview.getByRole('img', { name: 'Shelves of new library books' })).toBeVisible();
  await expect(preview).not.toContainText('{fig:');

  const sources = page.getByRole('region', { name: 'Sources', exact: true });
  await sources.getByLabel('Add a source').selectOption(ids.extraSource);
  await sources.getByRole('button', { name: 'Add source' }).click();
  await expect(page.getByRole('status')).toContainText('Source added');
  await expect(sources.locator(`a[href="/admin/review/${ids.extraSource}"]`)).toBeVisible();

  // ---------- Approve and publish ----------
  await page.getByRole('button', { name: 'Approve and publish to /news' }).click();
  await expect(page.getByRole('status')).toContainText(`/news/${SLUG}`);
  const { rows: [published] } = await db.query(`SELECT status, approved_by, slug, web_published_at FROM newsletter WHERE newsletter_id = $1`, [n.newsletter_id]);
  expect(published).toMatchObject({ status: 'approved', approved_by: editor.user_id, slug: SLUG });
  expect(published.web_published_at).toBeTruthy();
  await expect(page.getByLabel('Subject')).toHaveCount(0);   // no editing once approved

  // ---------- On /news, as a visitor (fresh browser, nothing cached) ----------
  const visitor = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const pub = await visitor.newPage();
  pub.on('console', (msg) => { if (msg.type() === 'error') problems.push(`public console: ${msg.text()}`); });
  await pub.goto('/news');
  const inline = pub.getByRole('article', { name: 'April at the school library' });
  await expect(inline.getByRole('heading', { name: 'April at the school library' })).toBeVisible();
  await expect(inline.locator('.news-issue-summary')).toHaveText('Reading every afternoon, and new books on the shelves.');
  await expect(inline).toContainText('Thank you to everyone who makes this possible.');
  await expect(inline).toContainText('Lily Teaiwa opens the library each afternoon.');
  await expect(inline).not.toContainText('{fig:');
  const listCover = inline.locator('.news-issue-cover').getByRole('img', { name: 'Shelves of new library books' });
  await expect(listCover).toHaveAttribute('src', `/admin/newsletters/public-cover/${SLUG}/${ids.photo}`);
  await listCover.scrollIntoViewIfNeeded();
  await expect.poll(() => listCover.evaluate((el) => el.complete && el.naturalWidth)).toBeGreaterThan(0);

  const subscribe = inline.getByRole('link', { name: 'Subscribe to Newsletter' });
  const signup = pub.getByRole('dialog', { name: 'Subscribe to Newsletter' });
  // Opening the signup must not push the page below it (the footer is
  // always below, whether or not there are past issues).
  const below = pub.locator('.site-footer');
  const belowPosition = () => below.evaluate((el) => el.getBoundingClientRect().top + window.scrollY);
  const belowTop = await belowPosition();
  await expect(subscribe).toHaveCSS('padding-inline-start', '12px');
  await subscribe.click();
  await expect(pub).toHaveURL('/news');
  await expect(signup).toBeVisible();
  await expect.poll(() => signup.evaluate((el) => el.matches(':modal'))).toBe(true);
  await expect(signup.getByRole('button', { name: 'Sign up' })).toHaveCSS('min-block-size', '44px');
  await expect(signup.getByRole('textbox', { name: 'Email' })).toBeFocused();
  await expect(signup.getByRole('checkbox', { name: 'I agree to receive newsletter emails.' })).toBeVisible();
  expect(await belowPosition()).toBeCloseTo(belowTop);
  await pub.keyboard.press('Escape');
  await expect(signup).toBeHidden();
  await expect(subscribe).toBeFocused();

  await pub.goto('/home');
  await pub.getByRole('link', { name: 'Subscribe to Newsletter' }).click();
  await expect(pub).toHaveURL('/news?subscribe=1#newsletter-signup');
  await expect(signup).toBeVisible();
  await signup.getByRole('button', { name: 'Close' }).click();
  await expect(signup).toBeHidden();

  const noScript = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 390, height: 844 } });
  const fallback = await noScript.newPage();
  await fallback.goto('/news');
  await fallback.locator('main').getByRole('link', { name: 'Subscribe to Newsletter' }).click();
  const fallbackDialog = fallback.getByRole('dialog', { name: 'Subscribe to Newsletter' });
  await expect(fallbackDialog).toBeVisible();
  await expect(fallbackDialog).toHaveCSS('position', 'fixed');
  const fallbackBounds = await fallbackDialog.boundingBox();
  expect(fallbackBounds.y + fallbackBounds.height / 2).toBeCloseTo(844 / 2, 0);
  await noScript.close();

  await pub.goto(`/news/${SLUG}`);
  await expect(pub.getByRole('heading', { level: 1, name: 'April at the school library' })).toBeVisible();
  await expect(pub.locator('.news-issue-summary')).toHaveText('Reading every afternoon, and new books on the shelves.');
  await expect(pub.locator('main')).toContainText('12');
  await expect(pub.locator('main')).toContainText('Lily Teaiwa opens the library each afternoon.');
  await expect(pub.locator('main')).not.toContainText('{fig:');
  await expect(pub.locator('a[href^="/admin/review"]')).toHaveCount(0);
  const img = pub.getByRole('img', { name: 'Shelves of new library books' });
  await expect(pub.locator('.news-issue-layout > .news-issue-cover').getByRole('img')).toHaveAttribute('src', `/admin/newsletters/public-cover/${SLUG}/${ids.photo}`);
  await expect(img).toHaveAttribute('loading', 'lazy');
  await img.scrollIntoViewIfNeeded();
  await expect.poll(() => img.evaluate((el) => el.complete && el.naturalWidth)).toBeGreaterThan(0);

  // Chromium's DevTools protocol can also test Slow 3G (400 ms latency, about 400 kbit/s down), in a
  // fresh browser with nothing cached: the heading and text are readable
  // before the photo arrives. Then the page weight of that first load, with
  // the photo scrolled into view and loaded (it's lazy).
  if (browserName === 'chromium') {
    const slow = await browser.newContext({ viewport: { width: 360, height: 740 } });
    const slowPage = await slow.newPage();
    const cdp = await slow.newCDPSession(slowPage);
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 400, downloadThroughput: 50_000, uploadThroughput: 50_000 });
    const t0 = Date.now();
    await slowPage.goto(`/news/${SLUG}`, { waitUntil: 'commit' });
    await expect(slowPage.getByRole('heading', { level: 1, name: 'April at the school library' })).toBeVisible({ timeout: 30_000 });
    await expect(slowPage.locator('main')).toContainText('Thank you to everyone', { timeout: 30_000 });
    const readable = (Date.now() - t0) / 1000;
    await slowPage.waitForLoadState('load', { timeout: 60_000 });
    const loaded = (Date.now() - t0) / 1000;
    const slowImg = slowPage.getByRole('img', { name: 'Shelves of new library books' });
    await slowImg.scrollIntoViewIfNeeded();
    await expect.poll(() => slowImg.evaluate((el) => el.complete && el.naturalWidth), { timeout: 60_000 }).toBeGreaterThan(0);
    const all = (Date.now() - t0) / 1000;
    const bytes = await slowPage.evaluate(() => [...performance.getEntriesByType('navigation'), ...performance.getEntriesByType('resource')]
      .reduce((sum, e) => sum + (e.transferSize || 0), 0));
    console.log(`[newsletter] Slow 3G, nothing cached: heading and text ${readable.toFixed(1)} s, load event ${loaded.toFixed(1)} s, photo ${all.toFixed(1)} s`);
    console.log(`[newsletter] first load with the photo: ${(bytes / 1024).toFixed(0)} KB (photo ${(ids.photoBytes / 1024).toFixed(0)} KB)`);
    expect(bytes).toBeGreaterThan(ids.photoBytes);    // the photo really was counted
    expect(bytes).toBeLessThan(1_000_000);
    await slow.close();
  }

  // ---------- Hide ----------
  await page.goto(draftUrl);
  await page.getByLabel('Reason (required)').fill('Shared too early');
  await page.getByRole('button', { name: 'Hide from /news' }).click();
  await expect(page.getByRole('status')).toContainText('Hidden');
  const { rows: [hidden] } = await db.query(`SELECT web_hidden_by, web_hidden_reason FROM newsletter WHERE newsletter_id = $1`, [n.newsletter_id]);
  expect(hidden).toEqual({ web_hidden_by: editor.user_id, web_hidden_reason: 'Shared too early' });
  const { rows: audit } = await db.query(`SELECT action FROM audit_log WHERE table_name = 'newsletter' AND record_id = $1 ORDER BY audit_id`, [String(n.newsletter_id)]);
  expect(audit.map((a) => a.action)).toEqual(['newsletter_create', 'newsletter_src_add', 'newsletter_publish', 'newsletter_hide']);

  await pub.goto('/news');
  await expect(pub.getByRole('heading', { name: 'April at the school library' })).toHaveCount(0);
  await expect(pub.getByRole('link', { name: 'April at the school library' })).toHaveCount(0);
  expect((await pub.goto(`/news/${SLUG}`)).status()).toBe(404);
  await visitor.close();

  // The 404 above logs one "Failed to load resource" in the visitor's console; that one is expected.
  expect(problems.filter((p) => !/404/.test(p))).toEqual([]);
});
