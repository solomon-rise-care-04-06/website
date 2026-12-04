// axe accessibility scan (Phase 6 B): the field screens on the target phone
// (sign in, PIN, home, new entry, Coach and its cards v2 screens, sync status) and our two admin page
// trees (review list + detail, conflicts list + detail, with a merge
// suggestion and pre-filled, and at phone width) on a desktop.
// WCAG 2.0/2.1/2.2 A and AA rules. Every finding is written to
// A11Y_OUT (default test-results/axe.json) with the page it was on.
//
// Ownership: violations in markup we own fail the test. A violation whose
// every element sits inside a teammate's shared partial (Heidi's admin
// navigation, views/admin/navigation.ejs, rendered as nav.srca-nav) is
// reported instead, because we don't edit their files.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Client } = require('pg');
const { test, expect } = require('@playwright/test');
const { choosePlace } = require('../helpers/field-place');
const AxeBuilder = require('@axe-core/playwright').default;
const { createStaffSession } = require('../helpers/staff-session');

const OUT = process.env.A11Y_OUT || path.join('test-results', 'axe.json');
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const TEAMMATE_SELECTORS = [{ owner: 'Heidi (views/admin/navigation.ejs)', test: (t) => /\.srca-nav\b|nav\[aria-label/.test(t) }];

const report = { generated_at: new Date().toISOString(), tags: TAGS, pages: [] };
// include: scan only that part of the page (the public /news pages: only
// <main>, which our code renders; the donor layout around it is a teammate's).
async function scan(page, name, { include } = {}) {
  const builder = new AxeBuilder({ page }).withTags(TAGS);
  if (include) builder.include(include);
  const res = await builder.analyze();
  const violations = res.violations.map((v) => {
    const targets = v.nodes.map((n) => n.target.join(' '));
    const owner = TEAMMATE_SELECTORS.find((o) => targets.every((t) => o.test(t)))?.owner || 'ours';
    return { id: v.id, impact: v.impact, help: v.help, owner, nodes: targets };
  });
  report.pages.push({ page: name, passes: res.passes.length, violations });
  return violations;
}

let db;
test.beforeAll(async () => {
  db = new Client({ connectionString: process.env.DATABASE_URL_TEST });
  await db.connect();
});
test.afterAll(async () => {
  await db?.end();
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  const total = (o) => report.pages.reduce((n, p) => n + p.violations.filter((v) => v.owner === o || (o !== 'ours' && v.owner !== 'ours')).length, 0);
  report.summary = { pages: report.pages.length, violations_ours: total('ours'), violations_teammates: total('teammates') };
  fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
});

test.describe('field screens (360x740 phone)', () => {
  test.use({ viewport: { width: 360, height: 740 } });

  test('sign in, PIN, home, new entry, Coach, sync status', async ({ page, context }) => {
    const ours = [];
    const check = async (name) => ours.push(...(await scan(page, `field: ${name}`)).filter((v) => v.owner === 'ours'));
    await context.grantPermissions(['geolocation']);
    await context.setGeolocation({ latitude: -9.4319, longitude: 159.9556, accuracy: 12 });

    await page.goto('/field/');
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    await check('sign in');
    await page.getByLabel('Email').fill('agent@example.org');
    await page.getByLabel('Password').fill('test-only-password');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.getByLabel('Choose a 4-number PIN').fill('2580');
    await page.getByLabel('Type the PIN again').fill('2580');
    await page.getByRole('button', { name: 'Set PIN' }).click();
    await expect(page.locator('#sync-banner-text')).toHaveText('All synced');
    await check('home');

    await page.locator('#tabs a[data-tab=new]').click();
    await expect(page.locator('#f-location')).toContainText('Your location saved');
    await check('new entry');

    await page.locator('#tabs a[data-tab=coach]').click();
    await expect(page.getByRole('heading', { name: 'Coach', level: 1 })).toBeVisible();
    await check('Coach');

    // Me, with the "add an authenticator" note (this agent has none).
    await page.locator('#tabs a[data-tab=me]').click();
    await expect(page.getByRole('region', { name: /Recommended: add an authenticator/ })).toBeVisible();
    await check('Me with authenticator note');

    // Sync status: one entry saved offline, waiting to send.
    await context.setOffline(true);
    await page.locator('#tabs a[data-tab=new]').click();
    await choosePlace(page, 'Test School Literacy');
    await page.getByLabel('Note', { exact: true }).fill('A11y scan entry');
    await page.getByRole('button', { name: 'Save on this phone' }).click();
    await expect(page.getByRole('heading', { name: 'Saved on this phone' })).toBeVisible();
    await page.locator('#tabs a[data-tab=home]').click();
    await expect(page.locator('#sync-banner-text')).not.toHaveText('All synced');
    await check('sync status');
    await context.setOffline(false);

    // PIN: reopening the app asks for the PIN.
    await page.reload();
    await expect(page.getByRole('button', { name: 'Enter', exact: true })).toBeVisible();
    await check('PIN unlock');

    expect(ours).toEqual([]);
  });

  // Coach cards v2 with the real 30 cards: Coach home with no signal, a v2
  // card, an old free-text card, "Find the right card" (a question and the
  // end screen), and the visit form "Record the commitment" opens.
  test('Coach cards: offline home, card, old card, Find the right card, pre-filled visit', async ({ page, context }) => {
    const seed = fs.readFileSync(path.join(__dirname, '..', '..', 'db', 'seed', 'playbook_cards.sql'), 'utf8');
    await db.query(seed);
    const ours = [];
    const check = async (name) => ours.push(...(await scan(page, `field: ${name}`)).filter((v) => v.owner === 'ours'));
    try {
      await context.grantPermissions(['geolocation']);
      await context.setGeolocation({ latitude: -9.4319, longitude: 159.9556, accuracy: 12 });
      await page.goto('/field/');
      await page.getByLabel('Email').fill('agent@example.org');
      await page.getByLabel('Password').fill('test-only-password');
      await page.getByRole('button', { name: 'Sign in' }).click();
      await page.getByLabel('Choose a 4-number PIN').fill('3690');
      await page.getByLabel('Type the PIN again').fill('3690');
      await page.getByRole('button', { name: 'Set PIN' }).click();
      await expect(page.locator('#sync-banner-text')).toHaveText('All synced');
      await page.waitForFunction(() => navigator.serviceWorker.controller !== null);

      await context.setOffline(true);
      await page.locator('#tabs a[data-tab=coach]').click();
      await expect(page.getByText(/^No signal\. All \d+ cards work offline\.$/)).toBeVisible();
      await check('Coach home, no signal');

      await page.getByRole('link', { name: 'Start the questions' }).click();
      await expect(page.getByText('Question 1 of 5')).toBeVisible();
      await check('Find the right card: question');
      await page.goto('/field/#/coach/find/done');
      await expect(page.getByText('Search the playbook or ask the Coach when you have signal.')).toBeVisible();
      await check('Find the right card: no match');

      await page.goto('/field/#/coach/card/PB-PRC-01');
      await expect(page.getByRole('heading', { name: 'Price that covers every cost', level: 1 })).toBeVisible();
      await check('card (v2)');
      await page.goto('/field/#/coach/card/T-PRICE');
      await expect(page.getByRole('heading', { name: 'Test pricing card', level: 1 })).toBeVisible();
      await check('card (old free text)');

      await page.goto('/field/#/coach/card/PB-CSH-01');
      await page.getByRole('button', { name: 'Record the commitment' }).click();
      await expect(page.locator('#f-note')).toHaveValue(/^Card PB-CSH-01\. Commitment: /);
      await check('visit pre-filled from a card');
      await context.setOffline(false);
    } finally {
      await db.query(`DELETE FROM coach_question_card WHERE card_id IN (SELECT card_id FROM playbook_card WHERE card_code LIKE 'PB-%')`);
      await db.query(`DELETE FROM playbook_card WHERE card_code LIKE 'PB-%'`);
    }
    expect(ours).toEqual([]);
  });
});

test.describe('staff sign-in for a field agent (360x740 phone)', () => {
  test.use({ viewport: { width: 360, height: 740 } });

  test('authenticator setup (recommended) and "You’re set up" after Skip for now', async ({ page }) => {
    const { hashPassword } = require('../../lib/auth');
    const email = `a11y-skip-${Date.now()}@example.org`;
    const password = 'A11y field agent password 654';
    await db.query(`INSERT INTO app_user (email, full_name, role, password_hash) VALUES ($1, 'A11y Agent', 'field', $2)`, [email, await hashPassword(password)]);
    const ours = [];
    const check = async (name) => ours.push(...(await scan(page, `sign-in: ${name}`)).filter((v) => v.owner === 'ours'));
    try {
      await page.goto('/admin/login');
      await check('staff sign in');
      await page.getByLabel('Email', { exact: true }).fill(email);
      await page.getByLabel('Password', { exact: true }).fill(password);
      await page.getByRole('button', { name: 'Continue' }).click();
      await expect(page.getByRole('heading', { name: 'Set up an authenticator (recommended)' })).toBeVisible();
      await check('set up an authenticator (recommended)');
      await page.getByRole('button', { name: 'Skip for now' }).click();
      await expect(page.getByRole('heading', { name: 'You’re set up.' })).toBeVisible();
      await check('you’re set up (skipped)');
    } finally {
      await db.query(`DELETE FROM audit_log WHERE record_id = (SELECT user_id::text FROM app_user WHERE email = $1) AND table_name = 'app_user'`, [email]);
      await db.query(`DELETE FROM app_user WHERE email = $1`, [email]);
    }
    expect(ours).toEqual([]);
  });
});

test.describe('admin pages (desktop)', () => {
  test.use({ viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: false });

  test('/admin/review, /admin/conflicts, /admin/field-devices, /admin/playbook and the confirm pages', async ({ page, context, request }) => {
    const ours = [];
    const check = async (name) => ours.push(...(await scan(page, `admin: ${name}`)).filter((v) => v.owner === 'ours'));

    // A same_entry conflict (so both trees have a detail page to scan).
    const email = `a11y-agent-${Date.now()}@example.org`;
    await db.query(`INSERT INTO app_user (email, full_name, role) VALUES ($1, 'A11y Agent', 'field')`, [email]);
    const deviceId = crypto.randomUUID();
    const { token } = await (await request.post('/field/api/login', {
      data: { email, password: 'test-only-password', code: '000000', device_id: deviceId },
    })).json();
    const { rows: [{ project_id: projectId }] } = await db.query(`SELECT project_id FROM project WHERE slug = 'test-school-literacy'`);
    const entryId = crypto.randomUUID();
    const entry = (note, base) => ({
      entry_id: entryId, base_version: base, entry_type: 'visit', project_id: projectId, business_id: null,
      entry_date: '2026-11-20', people_served: 8, latitude: -9.433, longitude: 159.95, gps_accuracy_m: 12,
      location_source: 'gps', note, recorded_at: '2026-11-20T02:00:00.000Z', metrics: null, story: null, photos: [],
    });
    for (const [note, base] of [['First', 0], ['Second phone', 1], ['Offline edit', 1]]) {
      await request.post('/field/api/sync', { headers: { Authorization: `Bearer ${token}` }, data: { device_id: deviceId, entries: [entry(note, base)] } });
    }

    // An entry with a person in a photo, for the consent section and the
    // Withdraw consent / Remove photo confirmation pages (Phase 6b).
    const peopleEntry = crypto.randomUUID();
    const consentId = crypto.randomUUID();
    const photoId = crypto.randomUUID();
    await request.post('/field/api/sync', { headers: { Authorization: `Bearer ${token}` }, data: {
      device_id: deviceId,
      consents: [{ consent_id: consentId, person_name: 'Ana Rove', method: 'verbal', is_minor: false, guardian_name: null,
        allow_website: true, allow_newsletter: false, given_at: '2026-11-20T01:00:00.000Z' }],
      entries: [{ ...entry('With a person', 0), entry_id: peopleEntry, photos: [{ photo_id: photoId, width_px: 1600, height_px: 1200,
        file_bytes: 300000, sha256: crypto.randomBytes(32).toString('hex'), has_people: true, alt_text: 'Ana at the tank', consent_ids: [consentId] }] }],
    } });

    const { rows: [editor] } = await db.query(`SELECT user_id FROM app_user WHERE email = 'editor@example.org'`);
    const staff = await createStaffSession(db, { id: editor.user_id, role: 'editor' }, 'e2e-only-secret');
    await context.addCookies([{ name: staff.name, value: encodeURIComponent(staff.value), domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);

    await page.goto('/admin/review');
    await expect(page.getByRole('heading', { level: 1, name: 'Review field entries' })).toBeVisible();
    await check('review list');
    await page.goto(`/admin/review/${entryId}`);
    await check('review detail');
    await page.goto('/admin/conflicts');
    await check('conflicts list');
    const { rows: [c] } = await db.query(`SELECT conflict_id FROM sync_conflict WHERE entry_id = $1`, [entryId]);
    await page.goto(`/admin/conflicts/${c.conflict_id}`);
    await check('conflict detail');
    await page.getByRole('button', { name: 'Suggest a merge' }).click();      // fake AI (playwright.config.js)
    await expect(page.getByText('Suggestion only. You decide.')).toBeVisible();
    await check('conflict detail with a suggestion');
    await page.getByRole('button', { name: 'Use suggestion' }).click();
    await check('conflict detail, pre-filled');
    await page.setViewportSize({ width: 390, height: 844 });                  // columns stack on a phone
    await check('conflict detail at phone width');
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/admin/review/${peopleEntry}`);
    await expect(page.getByRole('heading', { level: 2, name: 'People and consent' })).toBeVisible();
    await check('review detail with consent');
    await page.goto(`/admin/review/${peopleEntry}/consents/${consentId}/withdraw`);
    await check('withdraw consent confirm');
    await page.goto(`/admin/review/${peopleEntry}/photos/${photoId}/remove`);
    await check('remove photo confirm');
    await page.goto('/admin/field-devices');
    await expect(page.getByRole('heading', { level: 1, name: 'Field phones' })).toBeVisible();
    await check('field phones');
    await page.goto('/admin/playbook');
    await expect(page.getByRole('heading', { level: 1, name: 'Playbook: Pijin text' })).toBeVisible();
    await check('playbook');

    // Leave the database as we found it: other specs count open conflicts.
    await db.query(`DELETE FROM sync_conflict WHERE entry_id = $1 OR other_entry_id = $1`, [entryId]);
    await db.query(`DELETE FROM alert WHERE entity_type = 'sync_conflict' AND entity_id = $1`, [String(c.conflict_id)]);

    expect(ours).toEqual([]);
  });

  test('/admin/newsletters (list, draft, published issue, delete confirm) and the public /news pages', async ({ page, context }) => {
    const ours = [];
    const check = async (name, opts) => ours.push(...(await scan(page, name, opts)).filter((v) => v.owner === 'ours'));
    const { rows: [editor] } = await db.query(`SELECT user_id FROM app_user WHERE email = 'editor@example.org'`);
    const { rows: [school] } = await db.query(`SELECT project_id FROM project WHERE slug = 'test-school-literacy'`);
    const entryId = crypto.randomUUID();
    await db.query(
      `INSERT INTO field_entry (entry_id, project_id, entry_type, entry_date, people_served, recorded_by, recorded_at, review_status)
       VALUES ($1, $2, 'visit', '2025-05-02', 9, $3, now(), 'approved')`, [entryId, school.project_id, editor.user_id]);
    // The structured issue (lib/newsletter.js buildBody): h2 sections, an h3
    // per business, fact lists with <strong> labels, the fixed closing text.
    const body = ['<p>Our teams had a busy fortnight.</p>', '<h2>Highlights</h2><ul><li><strong>Test School Literacy</strong> (Education)</li></ul>',
      '<h2>Education</h2><ul><li><strong>People served:</strong> {fig:1}</li><li><strong>Site visits:</strong> {fig:2}</li></ul><p>Readers came every week.</p>',
      '<h2>Small businesses</h2><h3>Test Bakery</h3><p>Bakes bread for market stalls.</p><ul><li><strong>Started:</strong> March 2024</li><li><strong>Monthly target to cover its costs:</strong> SBD 5,000</li></ul><p>A steady month.</p>',
      '<h2>Why this matters</h2><p>SRCA starts small businesses and hires people from the community.</p>'].join('\n');
    const { rows: [draft] } = await db.query(
      `INSERT INTO newsletter (period_start, period_end, subject, summary, body_html)
       VALUES ('2025-05-01', '2025-05-14', 'May draft', 'A short summary.', $1) RETURNING newsletter_id`, [body]);
    const { rows: [issue] } = await db.query(
      `INSERT INTO newsletter (period_start, period_end, subject, summary, body_html, status, approved_by, approved_at, slug, web_published_at)
       VALUES ('2025-05-15', '2025-05-28', 'Late May update', 'What the field teams reported.', $1, 'approved', $2, now(), '2025-05-15-to-2025-05-28', now())
       RETURNING newsletter_id`, [body, editor.user_id]);
    for (const id of [draft.newsletter_id, issue.newsletter_id]) {
      await db.query(`INSERT INTO newsletter_source (newsletter_id, entry_id) VALUES ($1, $2)`, [id, entryId]);
    }
    const staff = await createStaffSession(db, { id: editor.user_id, role: 'editor' }, 'e2e-only-secret');
    await context.addCookies([{ name: staff.name, value: encodeURIComponent(staff.value), domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);

    await page.goto('/admin/newsletters');
    await expect(page.getByRole('heading', { level: 1, name: 'Newsletter' })).toBeVisible();
    await check('admin: newsletter list');
    await page.goto(`/admin/newsletters/${draft.newsletter_id}`);
    await expect(page.getByRole('heading', { level: 2, name: 'Figures and their source entries' })).toBeVisible();
    await check('admin: newsletter draft');
    await page.goto(`/admin/newsletters/${issue.newsletter_id}`);
    await check('admin: newsletter published');
    await page.goto(`/admin/newsletters/${draft.newsletter_id}/delete`);
    await check('admin: newsletter delete confirm');
    await page.goto('/news');
    // Since #87 /news shows the latest issue in full (a heading) and older
    // ones as links; other specs publish issues too, so this one may be either.
    await expect(page.getByRole('main').getByText('Late May update', { exact: true }).first()).toBeVisible();
    await check('public (main only): /news', { include: 'main' });
    await page.goto('/news/2025-05-15-to-2025-05-28');
    await expect(page.getByRole('heading', { level: 1, name: 'Late May update' })).toBeVisible();
    await check('public (main only): /news/<slug>', { include: 'main' });

    await db.query(`DELETE FROM newsletter WHERE newsletter_id = ANY($1::int[])`, [[draft.newsletter_id, issue.newsletter_id]]);
    expect(ours).toEqual([]);
  });

  test('/admin/inquiries (list, filtered, record as editor and viewer, phone width)', async ({ page, context }) => {
    const ours = [];
    const check = async (name) => ours.push(...(await scan(page, `admin: ${name}`)).filter((v) => v.owner === 'ours'));
    const stamp = Date.now();
    const { rows: [org] } = await db.query(`INSERT INTO organization (name) VALUES ($1) RETURNING org_id`, [`A11y Org ${stamp}`]);
    const mk = async (email, first) => (await db.query(
      `INSERT INTO contact (email, first_name, last_name, org_id, role_title) VALUES ($1, $2, 'Axe', $3, 'Director') RETURNING contact_id`,
      [email, first, org.org_id])).rows[0].contact_id;
    const cid = await mk(`a11y-${stamp}@example.org`, 'Rita');
    const other = await mk(`a11y-other-${stamp}@example.org`, 'Ola');
    const { rows: [inq] } = await db.query(
      `INSERT INTO inquiry (contact_id, inquiry_type, message, source_page, submitted_at) VALUES ($1, 'funder', 'Line one\nLine two', '/get-involved', now() - interval '12 days') RETURNING inquiry_id`, [cid]);
    await db.query(`INSERT INTO inquiry (contact_id, inquiry_type, message, source_page, submitted_at, first_response_at) VALUES ($1, 'donor', 'Earlier', '/give', now() - interval '40 days', now() - interval '39 days')`, [cid]);
    const { rows: [editor] } = await db.query(`SELECT user_id FROM app_user WHERE email = 'editor@example.org'`);
    await db.query(`INSERT INTO contact_note (contact_id, author_id, body) VALUES ($1, $2, 'Called Rita.')`, [cid, editor.user_id]);
    const staff = await createStaffSession(db, { id: editor.user_id, role: 'editor' }, 'e2e-only-secret');
    await context.addCookies([{ name: staff.name, value: encodeURIComponent(staff.value), domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);

    await page.goto('/admin/inquiries');
    await expect(page.getByRole('heading', { level: 1, name: 'Contact inquiries' })).toBeVisible();
    await check('inquiry list');
    await page.goto('/admin/inquiries?needs_reply=1&type=funder&q=Axe');
    await check('inquiry list, filtered');
    await page.goto('/admin/inquiries?q=nobody-matches-this');
    await check('inquiry list, empty');
    await page.goto(`/admin/inquiries/${inq.inquiry_id}`);
    await expect(page.getByRole('heading', { level: 2, name: 'Timeline' })).toBeVisible();
    await check('inquiry record');
    await page.getByRole('button', { name: 'Run triage' }).click();
    await expect(page.getByText('AI triage done.')).toBeVisible();
    await page.locator('.crm-suggestion summary').first().click();
    await page.getByRole('button', { name: 'Draft a reply' }).click();
    await expect(page.getByLabel('Reply', { exact: true })).toHaveValue(/^Hello Rita,/);
    await check('inquiry record with AI triage and a reply draft');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/admin/inquiries');
    await check('inquiry list at phone width');
    await page.goto(`/admin/inquiries/${inq.inquiry_id}`);
    await check('inquiry record at phone width');

    const { rows: [viewerUser] } = await db.query(
      `INSERT INTO app_user (email, full_name, role) VALUES ($1, 'A11y Viewer', 'viewer') RETURNING user_id`, [`a11y-viewer-${stamp}@example.org`]);
    const viewer = await createStaffSession(db, { id: viewerUser.user_id, role: 'viewer' }, 'e2e-only-secret');
    await context.addCookies([{ name: viewer.name, value: encodeURIComponent(viewer.value), domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/admin/inquiries/${inq.inquiry_id}`);
    await expect(page.getByText('You have read-only access.')).toBeVisible();
    await check('inquiry record (viewer)');

    await db.query(`DELETE FROM email_log WHERE contact_id = $1`, [cid]);
    await db.query(`DELETE FROM inquiry WHERE contact_id = $1`, [cid]);
    await db.query(`DELETE FROM contact WHERE contact_id = ANY($1::int[])`, [[cid, other]]);
    await db.query(`DELETE FROM organization WHERE org_id = $1`, [org.org_id]);
    expect(ours).toEqual([]);
  });

  // University project board (routes/admin-projects.js): the list with a
  // refused form, a project, and the application panel on its inquiry in
  // each state (to score, approved with milestones), at phone width, and
  // read-only for a viewer.
  test('/admin/projects and the university application panel', async ({ page, context }) => {
    const ours = [];
    const check = async (name) => ours.push(...(await scan(page, `admin: ${name}`)).filter((v) => v.owner === 'ours'));
    const stamp = Date.now();
    const { rows: [editor] } = await db.query(`SELECT user_id FROM app_user WHERE email = 'editor@example.org'`);
    const { rows: [proj] } = await db.query(`INSERT INTO university_project (title, problem_statement, skills_needed, funding_usd, apply_by)
      VALUES ($1, 'Water tanks run dry without warning.', 'IoT', 2000, '2099-01-31') RETURNING uproject_id`, [`A11y project ${stamp}`]);
    const { rows: [c] } = await db.query(`INSERT INTO contact (email, first_name, last_name, contact_type) VALUES ($1, 'Ana', 'Axe', 'university') RETURNING contact_id`, [`a11y-uni-${stamp}@example.edu`]);
    const { rows: [inq] } = await db.query(`INSERT INTO inquiry (contact_id, inquiry_type, message, source_page) VALUES ($1, 'university', 'We would like to apply.', '/contact') RETURNING inquiry_id`, [c.contact_id]);
    const { rows: [app] } = await db.query(`INSERT INTO university_application (uproject_id, contact_id, inquiry_id, team_size, proposal)
      VALUES ($1, $2, $3, 3, 'A sensor that texts staff.') RETURNING application_id`, [proj.uproject_id, c.contact_id, inq.inquiry_id]);
    await db.query(`INSERT INTO application_score (application_id, criterion_id, reviewer_id, score, comment)
      SELECT $1, criterion_id, $2, max_points - 1, 'Fine' FROM rubric_criterion`, [app.application_id, editor.user_id]);
    const staff = await createStaffSession(db, { id: editor.user_id, role: 'editor' }, 'e2e-only-secret');
    await context.addCookies([{ name: staff.name, value: encodeURIComponent(staff.value), domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);

    await page.goto('/admin/projects');
    await expect(page.getByRole('heading', { level: 1, name: 'Open projects' })).toBeVisible();
    await check('open projects list');
    await page.getByRole('link', { name: 'University applications' }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'University projects' })).toBeVisible();
    await check('university projects list');
    await page.getByRole('button', { name: 'Add university project' }).click(); // empty: refused, errors shown
    await expect(page.getByText('Give the project a title')).toBeVisible();
    await check('projects list with form errors');
    await page.goto(`/admin/projects/${proj.uproject_id}`);
    await check('project detail');
    await page.goto(`/admin/inquiries/${inq.inquiry_id}`);
    await expect(page.getByRole('heading', { level: 2, name: 'University application' })).toBeVisible();
    await check('inquiry with application to score');
    await db.query(`UPDATE university_application SET status = 'approved', decided_by = $2, decided_at = now() WHERE application_id = $1`, [app.application_id, editor.user_id]);
    await db.query(`INSERT INTO milestone (application_id, milestone_no, title, funding_usd, status, progress_report, report_submitted_at) VALUES
      ($1, 1, 'Plan', 500, 'reported', 'Plan agreed.', now()), ($1, 2, 'Prototype', 1500, 'open', NULL, NULL)`, [app.application_id]);
    await page.goto(`/admin/inquiries/${inq.inquiry_id}`);
    await expect(page.getByRole('button', { name: 'Approve report for milestone 1' })).toBeVisible();
    await check('inquiry with approved application and milestones');
    await page.setViewportSize({ width: 390, height: 844 });
    await check('inquiry with milestones at phone width');
    await page.goto('/admin/projects');
    await check('projects list at phone width');

    const { rows: [viewerUser] } = await db.query(
      `INSERT INTO app_user (email, full_name, role) VALUES ($1, 'A11y Uni Viewer', 'viewer') RETURNING user_id`, [`a11y-uni-viewer-${stamp}@example.org`]);
    const viewer = await createStaffSession(db, { id: viewerUser.user_id, role: 'viewer' }, 'e2e-only-secret');
    await context.addCookies([{ name: viewer.name, value: encodeURIComponent(viewer.value), domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/admin/projects/${proj.uproject_id}`);
    await check('project detail (viewer)');
    await page.goto(`/admin/inquiries/${inq.inquiry_id}`);
    await check('inquiry with application (viewer)');

    await db.query(`DELETE FROM university_project WHERE uproject_id = $1`, [proj.uproject_id]);
    await db.query(`DELETE FROM inquiry WHERE contact_id = $1`, [c.contact_id]);
    await db.query(`DELETE FROM contact WHERE contact_id = $1`, [c.contact_id]);
    expect(ours).toEqual([]);
  });

  test('/admin/content: site content list, an item with draft and history, errors, viewer', async ({ page, context }) => {
    const ours = [];
    const check = async (name) => ours.push(...(await scan(page, `admin: ${name}`)).filter((v) => v.owner === 'ours'));
    const stamp = Date.now();
    const { rows: [editor] } = await db.query(`SELECT user_id FROM app_user WHERE email = 'editor@example.org'`);
    const { rows: [biz] } = await db.query(`
      INSERT INTO business (project_id, pillar_id, name, slug, what_it_does, status)
      SELECT project_id, pillar_id, $1, $2, 'Sells fresh fish.', 'operating' FROM project LIMIT 1 RETURNING business_id`,
    [`A11y Fish Market ${stamp}`, `a11y-fish-${stamp}`]);
    await db.query(`INSERT INTO business_version (business_id, what_it_does, status, created_by, created_at, published_by, published_at) VALUES
      ($1, 'Sells fish.', 'archived', $2, now() - interval '2 days', $2, now() - interval '2 days'),
      ($1, 'Sells fresh fish.', 'published', $2, now() - interval '1 day', $2, now() - interval '1 day'),
      ($1, 'Sells fresh fish and ice.

Open every morning.', 'draft', $2, now(), NULL, NULL)`, [biz.business_id, editor.user_id]);
    const staff = await createStaffSession(db, { id: editor.user_id, role: 'editor' }, 'e2e-only-secret');
    await context.addCookies([{ name: staff.name, value: encodeURIComponent(staff.value), domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);

    await page.goto('/admin/content');
    await expect(page.getByRole('heading', { level: 1, name: 'Site content' })).toBeVisible();
    await check('site content list');
    await page.goto(`/admin/businesses/${biz.business_id}`);
    await expect(page.getByRole('button', { name: 'Publish draft' })).toBeVisible();
    await check('business profile with draft and history');
    await page.getByLabel('Text').fill('');
    await page.getByRole('button', { name: 'Save draft' }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    await check('business profile with an error');
    const { rows: [block] } = await db.query(`INSERT INTO content_block (page_key, block_key, label, max_length)
      VALUES ('a11y', $1, 'A11y: intro text', 300) RETURNING block_id`, [`intro-${stamp}`]);
    await page.goto(`/admin/pages/${block.block_id}`);
    await expect(page.getByText('the page shows its built-in wording')).toBeVisible();
    await check('page text block with nothing published');
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`/admin/businesses/${biz.business_id}`);
    await check('business profile at phone width');
    await page.goto('/admin/content');
    await check('site content list at phone width');

    const { rows: [viewerUser] } = await db.query(
      `INSERT INTO app_user (email, full_name, role) VALUES ($1, 'A11y Content Viewer', 'viewer') RETURNING user_id`, [`a11y-content-viewer-${stamp}@example.org`]);
    const viewer = await createStaffSession(db, { id: viewerUser.user_id, role: 'viewer' }, 'e2e-only-secret');
    await context.addCookies([{ name: viewer.name, value: encodeURIComponent(viewer.value), domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`/admin/businesses/${biz.business_id}`);
    await check('business profile (viewer)');

    await db.query(`DELETE FROM business WHERE business_id = $1`, [biz.business_id]);
    await db.query(`DELETE FROM content_block WHERE block_id = $1`, [block.block_id]);
    expect(ours).toEqual([]);
  });
  test('/admin/places (list, add form with errors, project and business pages as editor and viewer)', async ({ page, context }) => {
    const ours = [];
    const check = async (name) => ours.push(...(await scan(page, `admin: ${name}`)).filter((v) => v.owner === 'ours'));
    const { rows: [editor] } = await db.query(`SELECT user_id FROM app_user WHERE email = 'editor@example.org'`);
    const { rows: [biz] } = await db.query(`SELECT business_id FROM business WHERE slug = 'test-bakery'`);
    const { rows: [proj] } = await db.query(`SELECT project_id FROM project WHERE slug = 'test-school-literacy'`);
    const staff = await createStaffSession(db, { id: editor.user_id, role: 'editor' }, 'e2e-only-secret');
    await context.addCookies([{ name: staff.name, value: encodeURIComponent(staff.value), domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);

    await page.goto('/admin/places');
    await expect(page.getByRole('heading', { level: 1, name: 'Projects & businesses' })).toBeVisible();
    await check('places list');
    await page.goto('/admin/places/new?kind=business');
    await page.getByRole('button', { name: 'Add business' }).click(); // empty: refused, errors shown
    await expect(page.getByText('Enter a name.')).toBeVisible();
    await check('add business with errors');
    await page.goto(`/admin/places/project/${proj.project_id}`);
    await check('project page (editor)');
    await page.goto(`/admin/places/business/${biz.business_id}`);
    await check('business page (editor)');

    const { rows: [viewerUser] } = await db.query(
      `INSERT INTO app_user (email, full_name, role) VALUES ('viewer@example.org', 'Test Viewer', 'viewer')
       ON CONFLICT (email) DO UPDATE SET role = 'viewer' RETURNING user_id`);
    const viewer = await createStaffSession(db, { id: viewerUser.user_id, role: 'viewer' }, 'e2e-only-secret');
    await context.clearCookies();
    await context.addCookies([{ name: viewer.name, value: encodeURIComponent(viewer.value), domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);
    await page.goto(`/admin/places/business/${biz.business_id}`);
    await check('business page (viewer, read only)');
    expect(ours).toEqual([]);
  });
});
