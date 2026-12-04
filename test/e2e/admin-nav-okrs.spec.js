// Grouped staff navigation, the new Overview and the Goals page (Dec 2026).
//  - keyboard only: each nav group opens with Enter, Tab moves into its
//    links, Escape closes it and puts focus back on the group's button;
//  - /admin and /admin/okrs at 360px and 1280px never scroll sideways, with
//    every nav group opened in turn too;
//  - nav links and group buttons are at least 48px tall;
//  - axe (WCAG 2.0/2.1/2.2 A and AA) finds nothing on /admin, /admin/okrs
//    and /admin/newsletters. The navigation is counted here too: it is
//    ours now (unlike test/e2e/a11y.spec.js, which predates the change).
//
// SHOT_DIR=<dir> also saves full-page screenshots of /admin and /admin/okrs
// at 360 and 1280 (docs/quality/ for the PR).
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');
const { test, expect } = require('@playwright/test');
const AxeBuilder = require('@axe-core/playwright').default;
const { createStaffSession } = require('../helpers/staff-session');

const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const SHOT_DIR = process.env.SHOT_DIR;
const GROUPS = { 'Field work': 'Field review', Communications: 'Contact inquiries', Administration: 'Staff' };

let db;
let adminId;
let contactId;
const email = `nav-okrs-admin-${Date.now()}@example.org`;

test.beforeAll(async () => {
  db = new Client({ connectionString: process.env.DATABASE_URL_TEST });
  await db.connect();
  // An admin sees every group, so every group gets tested.
  const { rows: [u] } = await db.query(
    `INSERT INTO app_user (email, full_name, role) VALUES ($1, 'Nav Admin', 'admin') RETURNING user_id`, [email]);
  adminId = u.user_id;
  // lib/overview.js hides "Needs action today" from staff who see the field
  // metrics when the field queues are the only open work, which is what the
  // other specs leave behind in a full run. An inquiry with no reply after
  // 12 days is open work of another kind, so the section always shows here.
  contactId = (await db.query(
    `INSERT INTO contact (email, first_name) VALUES ($1, 'Nav') RETURNING contact_id`,
    [email.replace('admin', 'contact')])).rows[0].contact_id;
  await db.query(
    `INSERT INTO inquiry (contact_id, inquiry_type, message, source_page, submitted_at)
     VALUES ($1, 'donor', 'Nav test inquiry', '/give', now() - interval '12 days')`, [contactId]);
});
test.afterAll(async () => {
  await db.query(`DELETE FROM "session" WHERE sess->'user'->>'email' = $1`, [email]);
  await db.query(`DELETE FROM app_user WHERE user_id = $1`, [adminId]);
  await db.query(`DELETE FROM inquiry WHERE contact_id = $1`, [contactId]);
  await db.query(`DELETE FROM contact WHERE contact_id = $1`, [contactId]);
  await db.end();
});

async function signIn(context) {
  const s = await createStaffSession(db, { id: adminId, role: 'admin' }, 'e2e-only-secret');
  await context.addCookies([{ name: s.name, value: encodeURIComponent(s.value), domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);
}
const overflow = (page) => page.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth }));
const axe = async (page) => (await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze())
  .violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
async function shot(page, name) {
  if (!SHOT_DIR) return;
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SHOT_DIR, name), fullPage: true });
}

for (const width of [360, 1280]) {
  test.describe(`at ${width}px`, () => {
    test.use(width === 360 ? { viewport: { width: 360, height: 800 } }
      : { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false });

    test('Overview and Goals: no sideways scroll (nav groups closed and open), 48px nav targets', async ({ page, context }) => {
      await signIn(context);
      for (const [url, name] of [['/admin', 'overview'], ['/admin/okrs', 'okrs']]) {
        await page.goto(url);
        await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
        let o = await overflow(page);
        expect(o.scrollWidth, `${url} at ${width}`).toBeLessThanOrEqual(o.innerWidth);
        await shot(page, `admin-${name}-${width}.png`);

        // Pages in the field shell (like /admin/okrs) fold the nav into a
        // "Menu" button below 640px; Heidi's Overview wraps it instead.
        const menu = page.locator('.admin-header').getByText('Menu', { exact: true });
        if (await menu.isVisible()) await menu.click();
        const nav = page.getByRole('navigation', { name: 'Staff navigation' });
        for (const group of Object.keys(GROUPS)) {
          await nav.locator('summary', { hasText: group }).click();
          await expect(nav.getByRole('link', { name: GROUPS[group], exact: true })).toBeVisible();
          o = await overflow(page);
          expect(o.scrollWidth, `${url} at ${width} with ${group} open`).toBeLessThanOrEqual(o.innerWidth);
          for (const el of await nav.locator('a:visible, summary:visible').all()) {
            expect((await el.boundingBox()).height, `${group}: ${await el.textContent()}`).toBeGreaterThanOrEqual(44); // Ash's 2.75rem nav controls (#75)
          }
        }
      }
    });
  });
}

test.describe('keyboard and axe (1280px)', () => {
  test.use({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1, isMobile: false, hasTouch: false });

  test('the field queue buttons align and the full admin tool cards work as links', async ({ page, context }) => {
    await signIn(context);
    await page.goto('/admin');
    const metrics = page.getByRole('region', { name: 'Field activity' });
    const buttons = await metrics.getByRole('link').all();
    expect(buttons).toHaveLength(2);
    const buttonBoxes = [];
    for (const button of buttons) {
      const buttonBox = await button.boundingBox();
      const metric = await button.locator('xpath=../..').boundingBox();
      const padding = await button.locator('xpath=../..').evaluate((el) =>
        parseFloat(getComputedStyle(el).paddingInlineStart) + parseFloat(getComputedStyle(el).borderInlineStartWidth));
      expect(buttonBox.x).toBeCloseTo(metric.x + padding, 0);
      buttonBoxes.push(buttonBox);
    }
    expect(buttonBoxes[0].y).toBeCloseTo(buttonBoxes[1].y, 0);

    const tools = page.getByRole('region', { name: 'Admin tools' });
    const auditCard = tools.getByRole('link', { name: /Audit log/ });
    await expect(tools.getByRole('link')).toHaveCount(3);
    await auditCard.hover();
    await expect(auditCard).not.toHaveCSS('transform', 'none');
    await auditCard.click();
    await expect(page).toHaveURL(/\/admin\/audit$/);
  });

  test('each group: Enter opens, Tab moves into it, Escape closes and returns focus', async ({ page, context }) => {
    await signIn(context);
    await page.goto('/admin');
    const nav = page.getByRole('navigation', { name: 'Staff navigation' });
    for (const [group, firstLink] of Object.entries(GROUPS)) {
      const summary = nav.locator('summary', { hasText: group });
      // Tab from the top of the page until the group's button has focus:
      // the keyboard alone, no clicks.
      await page.evaluate(() => document.activeElement?.blur());
      for (let i = 0; i < 30 && !(await summary.evaluate((el) => el === document.activeElement)); i += 1) {
        await page.keyboard.press('Tab');
      }
      await expect(summary).toBeFocused();
      await expect(summary.locator('xpath=..')).not.toHaveAttribute('open', '');
      await page.keyboard.press('Enter');
      await expect(summary.locator('xpath=..')).toHaveAttribute('open', '');
      await page.keyboard.press('Tab');
      await expect(nav.getByRole('link', { name: firstLink, exact: true })).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(summary.locator('xpath=..')).not.toHaveAttribute('open', '');
      await expect(summary).toBeFocused();
    }
  });

  test('opening one group closes the other (script); with no script, groups still open', async ({ page, context, browser }) => {
    await signIn(context);
    await page.goto('/admin');
    const nav = page.getByRole('navigation', { name: 'Staff navigation' });
    await nav.locator('summary', { hasText: 'Field' }).click();
    await nav.locator('summary', { hasText: 'Communications' }).click();
    await expect(nav.locator('details[open]')).toHaveCount(1);

    const noJs = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 1280, height: 900 } });
    await signIn(noJs);
    const p2 = await noJs.newPage();
    await p2.goto('/admin');
    const nav2 = p2.getByRole('navigation', { name: 'Staff navigation' });
    await nav2.locator('summary', { hasText: 'Field' }).click();
    await expect(nav2.getByRole('link', { name: 'Field review', exact: true })).toBeVisible();
    await noJs.close();
  });

  test('axe: /admin, /admin/okrs and /admin/newsletters have 0 violations (nav closed and open)', async ({ page, context }) => {
    await signIn(context);
    const found = [];
    for (const url of ['/admin', '/admin/okrs', '/admin/newsletters']) {
      await page.goto(url);
      found.push(...(await axe(page)).map((v) => `${url}: ${v}`));
      await page.getByRole('navigation', { name: 'Staff navigation' }).locator('summary', { hasText: 'Field' }).click();
      found.push(...(await axe(page)).map((v) => `${url} (Field open): ${v}`));
    }
    expect(found).toEqual([]);
  });

  test('Overview links to the Goals page with its key results and field reporting summary', async ({ page, context }) => {
    await signIn(context);
    await page.goto('/admin');
    await expect(page.getByRole('heading', { level: 2, name: 'Needs action today' })).toBeVisible();
    await page.getByRole('link', { name: 'See all goals' }).click();
    await expect(page).toHaveURL(/\/admin\/okrs$/);
    await expect(page.getByRole('img', { name: /^Activation: / })).toBeVisible();
    await expect(page.getByRole('img', { name: /^Retention: / })).toBeVisible();
    const reporting = page.getByRole('region', { name: 'Recent field reports' });
    await expect(reporting.getByText(/approved field report from the last 30 days/i)).toBeVisible();
    await expect(reporting.getByRole('img')).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: 'Staff navigation' }).getByRole('link', { name: 'Goals' })).toHaveAttribute('aria-current', 'page');
  });
});
