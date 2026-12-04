// Our admin pages on a phone (PR admin-mobile). At 360x740 none of them may
// scroll sideways as a whole page: document.scrollWidth <= innerWidth. A
// table that is wider than the screen must scroll inside its own card (or,
// for our list tables, turn into stacked cards below 640px).
//
// Pages: review list + detail, conflicts list + detail, field phones,
// playbook, inquiries list + record, newsletters list + detail. The data has
// the long values that used to push pages wide: a long email address, a long
// organisation name, a URL with no spaces in the message, several source
// entries per newsletter figure.
//
// Also checks, at 360px: the staff nav is one "Menu" button that opens the
// top level, and each nav group opens in place; list tables are labelled
// cards; tap targets in <main> and the nav are at least 48px tall; axe finds
// nothing (WCAG 2.2 AA) on any page or the open menu.
// At 1280px the nav shows its top level and every group's links when opened,
// and the tables are tables.
//
// SHOT_DIR=<dir> also saves a full-page screenshot of every page at 360 and
// 768 wide (for the PR's before/after pictures).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Client } = require('pg');
const { test, expect } = require('@playwright/test');
const AxeBuilder = require('@axe-core/playwright').default;
const { createStaffSession } = require('../helpers/staff-session');

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const axe = async (page, name) => (await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze())
  .violations.map((v) => `${name}: ${v.id} (${v.nodes.map((n) => n.target.join(' ')).join(', ')})`);

const SHOT_DIR = process.env.SHOT_DIR;
const LONG_EMAIL = 'programme.coordinator.partnerships@ministry-of-education-and-human-resources-development.gov.sb';
const LONG_URL = 'https://www.example.org/reports/2026/annual-community-development-programme-evaluation-final-version.pdf';

let db;
const made = {};
const pages = [];

test.beforeAll(async ({ request }) => {
  db = new Client({ connectionString: process.env.DATABASE_URL_TEST });
  await db.connect();
  const stamp = Date.now();

  // An admin, so the nav has every link (Field phones, Playbook, Newsletter,
  // Staff, Audit log): the widest it gets.
  made.adminEmail = `mobile-admin-${stamp}@example.org`;
  const { rows: [admin] } = await db.query(
    `INSERT INTO app_user (email, full_name, role) VALUES ($1, 'Mobile Admin', 'admin') RETURNING user_id`, [made.adminEmail]);
  made.adminId = admin.user_id;

  // A field agent with a phone signed in, two entries and a same_entry conflict.
  made.agentEmail = `mobile-agent-${stamp}@example.org`;
  await db.query(`INSERT INTO app_user (email, full_name, role) VALUES ($1, 'Mobile Agent', 'field')`, [made.agentEmail]);
  const deviceId = crypto.randomUUID();
  const { token } = await (await request.post('/field/api/login', {
    data: { email: made.agentEmail, password: 'test-only-password', device_id: deviceId },
  })).json();
  const { rows: [{ project_id: projectId }] } = await db.query(`SELECT project_id FROM project WHERE slug = 'test-school-literacy'`);
  made.entryId = crypto.randomUUID();
  const entry = (note, base) => ({
    entry_id: made.entryId, base_version: base, entry_type: 'visit', project_id: projectId, business_id: null,
    entry_date: '2026-11-20', people_served: 8, latitude: -9.433, longitude: 159.95, gps_accuracy_m: 12,
    location_source: 'gps', note, recorded_at: '2026-11-20T02:00:00.000Z', metrics: null, story: null, photos: [],
  });
  for (const [note, base] of [[`First visit. Report: ${LONG_URL}`, 0], ['Second phone', 1], ['Offline edit', 1]]) {
    await request.post('/field/api/sync', { headers: { Authorization: `Bearer ${token}` }, data: { device_id: deviceId, entries: [entry(note, base)] } });
  }
  made.conflictId = (await db.query(`SELECT conflict_id FROM sync_conflict WHERE entry_id = $1`, [made.entryId])).rows[0].conflict_id;

  // A newsletter whose figure has three source entries.
  made.nlEntries = [];
  for (const d of ['2025-05-02', '2025-05-05', '2025-05-09']) {
    const id = crypto.randomUUID();
    await db.query(
      `INSERT INTO field_entry (entry_id, project_id, entry_type, entry_date, people_served, recorded_by, recorded_at, review_status)
       VALUES ($1, $2, 'visit', $3, 9, $4, now(), 'approved')`, [id, projectId, d, made.adminId]);
    made.nlEntries.push(id);
  }
  const body = '<p>Our teams served {fig:1} people at {fig:2} site visits.</p><h2>In numbers</h2><ul><li>People served: {fig:1}</li></ul>';
  made.newsletterId = (await db.query(
    `INSERT INTO newsletter (period_start, period_end, subject, summary, body_html)
     VALUES ('2025-05-01', '2025-05-14', 'May draft', 'A short summary.', $1) RETURNING newsletter_id`, [body])).rows[0].newsletter_id;
  for (const id of made.nlEntries) {
    await db.query(`INSERT INTO newsletter_source (newsletter_id, entry_id) VALUES ($1, $2)`, [made.newsletterId, id]);
  }

  // An inquiry with a long email, organisation and a URL in the message.
  made.orgId = (await db.query(`INSERT INTO organization (name) VALUES ($1) RETURNING org_id`,
    [`Ministry of Education and Human Resources Development ${stamp}`])).rows[0].org_id;
  made.contactId = (await db.query(
    `INSERT INTO contact (email, first_name, last_name, org_id, role_title) VALUES ($1, 'Grace', 'Longname-Taloikwai', $2, 'Programme Coordinator') RETURNING contact_id`,
    [LONG_EMAIL.replace('@', `.${stamp}@`), made.orgId])).rows[0].contact_id;
  made.inquiryId = (await db.query(
    `INSERT INTO inquiry (contact_id, inquiry_type, message, source_page, submitted_at)
     VALUES ($1, 'funder', $2, '/get-involved/partner-with-us-on-a-programme', now() - interval '9 days') RETURNING inquiry_id`,
    [made.contactId, `Hello, our evaluation is here: ${LONG_URL}\nPlease call me.`])).rows[0].inquiry_id;

  pages.push(
    ['review list', '/admin/review'],
    ['review detail', `/admin/review/${made.entryId}`],
    ['conflicts list', '/admin/conflicts'],
    ['conflict detail', `/admin/conflicts/${made.conflictId}`],
    ['field phones', '/admin/field-devices'],
    ['playbook', '/admin/playbook'],
    ['inquiries list', '/admin/inquiries'],
    ['inquiry record', `/admin/inquiries/${made.inquiryId}`],
    ['newsletters list', '/admin/newsletters'],
    ['newsletter detail', `/admin/newsletters/${made.newsletterId}`],
  );
});

test.afterAll(async () => {
  if (!db) return;
  await db.query(`DELETE FROM sync_conflict WHERE entry_id = $1 OR other_entry_id = $1`, [made.entryId]);
  await db.query(`DELETE FROM alert WHERE entity_type = 'sync_conflict' AND entity_id = $1`, [String(made.conflictId)]);
  await db.query(`DELETE FROM newsletter WHERE newsletter_id = $1`, [made.newsletterId]);
  await db.query(`DELETE FROM email_log WHERE contact_id = $1`, [made.contactId]);
  await db.query(`DELETE FROM inquiry WHERE contact_id = $1`, [made.contactId]);
  await db.query(`DELETE FROM contact WHERE contact_id = $1`, [made.contactId]);
  await db.query(`DELETE FROM organization WHERE org_id = $1`, [made.orgId]);
  await db.end();
});

async function signIn(context) {
  const staff = await createStaffSession(db, { id: made.adminId, role: 'admin' }, 'e2e-only-secret');
  await context.addCookies([{ name: staff.name, value: encodeURIComponent(staff.value), domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);
}

// Elements that stick out past the right edge without a scrolling box
// around them: what makes the page itself scroll sideways.
const overflow = (page) => page.evaluate(() => {
  const vw = window.innerWidth;
  const scrolls = (el) => { for (let p = el.parentElement; p; p = p.parentElement) { const o = getComputedStyle(p).overflowX; if (o === 'auto' || o === 'scroll' || o === 'hidden') return true; } return false; };
  const out = [];
  for (const el of document.body.querySelectorAll('*')) {
    const r = el.getBoundingClientRect();
    if (r.width && r.right > vw + 0.5 && !scrolls(el)) {
      out.push(`${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${el.className && typeof el.className === 'string' ? `.${el.className.trim().split(/\s+/).join('.')}` : ''} right=${Math.round(r.right)}`);
    }
  }
  const desc = (el) => `${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? `.${el.className.trim().split(/\s+/).join('.')}` : ''}`;
  const outer = [...document.body.querySelectorAll('*')].filter((el) => { const r = el.getBoundingClientRect(); const pr = el.parentElement.getBoundingClientRect(); return r.width && r.right > vw + 0.5 && pr.right <= vw + 0.5; })
    .map((el) => { let p = el.parentElement; while (p && getComputedStyle(p).overflowX === 'visible') p = p.parentElement; return `${desc(el)} right=${Math.round(el.getBoundingClientRect().right)} box=${p ? desc(p) + ':' + getComputedStyle(p).overflowX : 'none'}`; });
  return { scrollWidth: document.documentElement.scrollWidth, innerWidth: vw, offenders: out.slice(0, 8), outer: outer.slice(0, 6) };
});

async function shot(page, name, width) {
  if (!SHOT_DIR) return;
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SHOT_DIR, `${name.replace(/\s+/g, '-')}-${width}.png`), fullPage: true });
}

test.describe('our admin pages at 360x740', () => {
  // isMobile off: with it on, Chrome widens the layout viewport to fit a
  // too-wide page, so innerWidth grows with it and hides the problem. The
  // check is against the real 360px.
  test.use({ viewport: { width: 360, height: 740 }, deviceScaleFactor: 1, isMobile: false, hasTouch: true });

  test('no page scrolls sideways; nav is a Menu button; list tables are cards; 44px targets', async ({ page, context }) => {
    await signIn(context);
    const wide = [];
    const small = [];
    const a11y = [];
    for (const [name, url] of pages) {
      await page.goto(url);
      await expect(page.locator('h1')).toBeVisible();
      const o = await overflow(page);
      expect(o.innerWidth).toBe(360);
      if (o.scrollWidth > o.innerWidth) wide.push({ name, ...o });
      // Tap targets inside <main>: links, buttons, inputs, selects, summaries.
      // A checkbox's target is its label. Links inside a sentence (p, li,
      // dd, td) are exempt, as in WCAG 2.5.8.
      small.push(...(await page.evaluate((pageName) => [...document.querySelectorAll(
        'main :is(a[href], button, input:not([type=hidden]), select, textarea, summary)')]
        .map((el) => (el.matches('[type=checkbox], [type=radio]') && el.id && document.querySelector(`label[for="${el.id}"]`)) || el)
        .filter((el) => { const r = el.getBoundingClientRect(); return r.width && r.height && getComputedStyle(el).visibility !== 'hidden'; })
        .filter((el) => el.getBoundingClientRect().height < 43.5 && !el.closest('p, li, dd, td, .srca-help, .crm-quote'))
        .map((el) => `${pageName}: ${el.tagName.toLowerCase()} "${(el.textContent || el.value || el.name || '').trim().slice(0, 40)}" ${Math.round(el.getBoundingClientRect().height)}px`), name)));
      a11y.push(...(await axe(page, name)));
      await shot(page, name, 360);
    }
    expect(wide, JSON.stringify(wide, null, 2)).toEqual([]);
    expect(small).toEqual([]);
    expect(a11y).toEqual([]);

    // Nav: one Menu button; the links are hidden until it opens.
    await page.goto('/admin/review');
    const menu = page.locator('.admin-header').getByText('Menu', { exact: true });
    await expect(menu).toBeVisible();
    // Ash's admin-chrome.css (#75): nav controls are 2.75rem = 44px.
    expect((await menu.boundingBox()).height).toBeGreaterThanOrEqual(44);
    const nav = page.getByRole('navigation', { name: 'Staff navigation' });
    await expect(nav.getByRole('link', { name: 'Inquiries', exact: true })).toBeHidden();
    const header = await page.locator('.admin-header').boundingBox();
    expect(header.height).toBeLessThan(160);
    await menu.focus();
    await page.keyboard.press('Enter');
    // Grouped nav (Dec 2026): the Menu shows the top level; each group
    // (a <details>) opens in place with Enter.
    await expect(nav.getByRole('link', { name: 'Overview', exact: true })).toBeVisible();
    await nav.locator('summary', { hasText: 'Field' }).focus();
    await page.keyboard.press('Enter');
    await expect(nav.getByRole('link', { name: 'Field review' })).toHaveAttribute('aria-current', 'page');
    await nav.locator('summary', { hasText: 'Communications' }).focus();
    await page.keyboard.press('Enter');
    await expect(nav.getByRole('link', { name: 'Newsletter', exact: true })).toBeVisible();
    for (const link of await nav.getByRole('link').all()) expect((await link.boundingBox()).height).toBeGreaterThanOrEqual(44);
    for (const summary of await nav.locator('summary').all()) expect((await summary.boundingBox()).height).toBeGreaterThanOrEqual(44);
    // With the menu open, scan the header only: the page under it was
    // scanned above with the menu closed, and the open menu (two groups
    // expanded) partly covers the first table row, which axe would report
    // as that link's target size.
    expect((await new AxeBuilder({ page }).withTags(AXE_TAGS).include('.admin-header').analyze()).violations
      .map((v) => `nav open: ${v.id} (${v.nodes.map((n) => n.target.join(' ')).join(', ')})`)).toEqual([]);
    await shot(page, 'nav open', 360);

    // A list table is cards: header row hidden, each row a card with the
    // place first, labelled values, and the action link last.
    await page.keyboard.press('Escape');
    const row = page.locator('main table tbody tr').first();
    await expect(page.locator('main table thead')).toHaveCSS('position', 'absolute');
    await expect(row).toHaveCSS('display', 'flex');
    await expect(row.locator('td[data-label="Agent"]')).toBeVisible();
    const action = row.getByRole('link', { name: /^Review entry/ });
    await expect(action).toBeVisible();
    expect((await action.boundingBox()).y).toBeGreaterThan((await row.locator('td[data-label="GPS distance"]').boundingBox()).y);

    // Newsletter figures: the figure's name is the card title, above its
    // placeholder, even though it is the second cell.
    await page.goto(`/admin/newsletters/${made.newsletterId}`);
    const fig = page.locator('main table.admin-cards tbody tr').first();
    expect((await fig.locator('th').boundingBox()).y).toBeLessThan((await fig.locator('td[data-label="Placeholder"]').boundingBox()).y);
  });
});

test.describe('our admin pages at 768 and 1280', () => {
  test.use({ viewport: { width: 768, height: 1024 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false });

  test('768: no page scrolls sideways', async ({ page, context }) => {
    await signIn(context);
    const wide = [];
    for (const [name, url] of pages) {
      await page.goto(url);
      const o = await overflow(page);
      if (o.scrollWidth > o.innerWidth) wide.push({ name, ...o });
      await shot(page, name, 768);
    }
    expect(wide, JSON.stringify(wide, null, 2)).toEqual([]);
  });

  test('1280: nav shows every link, no Menu button; tables stay tables', async ({ page, context }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await signIn(context);
    await page.goto('/admin/review');
    const nav = page.getByRole('navigation', { name: 'Staff navigation' });
    // Grouped nav (Dec 2026): top-level links and the five group buttons are
    // all visible; each group's links show when it opens.
    for (const name of ['Overview', 'Goals', 'Inquiries', 'Open projects', 'Site content']) await expect(nav.getByRole('link', { name, exact: true })).toBeVisible();
    const groups = { 'Field work': ['Field review', 'Sync conflicts', 'Projects & businesses', 'Field phones', 'Playbook'], Communications: ['Newsletter', 'Newsletter subscribers'], Administration: ['Staff', 'Audit log'] };
    for (const [group, links] of Object.entries(groups)) {
      await nav.locator('summary', { hasText: group }).click();
      for (const name of links) await expect(nav.getByRole('link', { name, exact: true })).toBeVisible();
    }
    await expect(page.locator('.admin-header').getByText('Menu', { exact: true })).toBeHidden();
    await expect(page.locator('main table thead')).toBeVisible();
    await expect(page.locator('main table tbody tr').first()).toHaveCSS('display', 'table-row');
    await expect(page.getByRole('link', { name: /^Review entry/ }).first()).toBeVisible();
    await nav.getByRole('link', { name: 'Staff', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Staff', exact: true })).toBeVisible();
  });
});
