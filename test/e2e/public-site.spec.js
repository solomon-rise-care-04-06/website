// The public site's team, partners and documents through the real admin
// forms, then the public pages they feed. As an editor: add a board member
// with a photo (shown, a named contact), a partner with a logo, and a PDF;
// About, Contact and Accountability then list them. Also: axe on the new
// admin pages and the three public pages, and each public page's first load
// stays under 1 MB with the uploaded images. With SITE_SHOT_DIR set, saves
// About, Contact and Accountability at 360 and 1280 px (docs/quality/).
const path = require('path');
const sharp = require('sharp');
const { Client } = require('pg');
const { test, expect } = require('@playwright/test');
const AxeBuilder = require('@axe-core/playwright').default;
const { createStaffSession } = require('../helpers/staff-session');

const SHOTS = process.env.SITE_SHOT_DIR;
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const STAMP = Date.now();
const TAG = `E2E Site ${STAMP}`;
let db;

test.beforeAll(async () => { db = new Client({ connectionString: process.env.DATABASE_URL_TEST }); await db.connect(); });
test.afterAll(async () => {
  await db.query(`DELETE FROM team_member WHERE full_name LIKE 'E2E Site %'`);
  await db.query(`DELETE FROM governance_document WHERE title LIKE 'E2E Site %'`);
  await db.query(`UPDATE organization SET is_public_partner = false WHERE name LIKE 'E2E Site %'`);
  await db.end();
});

const signIn = async (context) => {
  const { rows: [u] } = await db.query(`SELECT user_id FROM app_user WHERE email = 'editor@example.org'`);
  const s = await createStaffSession(db, { id: u.user_id, role: 'editor' }, 'e2e-only-secret');
  await context.addCookies([{ name: s.name, value: encodeURIComponent(s.value), domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);
};
const photo = (w, h) => {
  const raw = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
    const i = (y * w + x) * 3;
    raw[i] = 40 + (x * 180) / w; raw[i + 1] = 90 + (y * 120) / h; raw[i + 2] = 70 + ((x + y) % 50);
  }
  return sharp(raw, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
};
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n', 'latin1');

// include: scan only that part (the public pages: only <main>, where these
// lists and texts go; the donor layout around it is Ash's and unchanged).
async function axe(page, name, include) {
  const builder = new AxeBuilder({ page }).withTags(TAGS);
  if (include) builder.include(include);
  const res = await builder.analyze();
  expect(res.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`), name).toEqual([]);
}

// Bytes the page downloads on first load (before any scrolling).
async function firstLoadBytes(page, url) {
  let total = 0;
  const pending = [];
  const onResponse = (r) => pending.push(r.body().then((b) => { total += b.length; }).catch(() => {}));
  page.on('response', onResponse);
  await page.goto(url, { waitUntil: 'networkidle' });
  await Promise.all(pending);
  page.off('response', onResponse);
  return total;
}

async function shoot(page, name) {
  // Bring lazy images in before a full-page shot.
  await page.evaluate(async () => {
    for (let y = 0; y < document.body.scrollHeight; y += 500) { window.scrollTo(0, y); await new Promise((r) => setTimeout(r, 60)); }
    window.scrollTo(0, 0);
    await document.fonts.ready;
  });
  await page.waitForLoadState('networkidle');
  const width = page.viewportSize().width;
  const sw = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(sw, `${name} at ${width}px scrolls sideways`).toBeLessThanOrEqual(width);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `public-${name}-${width}.png`), fullPage: true });
}

test('an editor adds a board member, a partner and a document, and About, Contact and Accountability list them', async ({ page, context }) => {
  test.setTimeout(120_000);
  await signIn(context);
  await page.setViewportSize({ width: 1280, height: 900 });

  // Team: reached from Site content (the nav itself is unchanged).
  await page.goto('/admin/content');
  await page.getByRole('link', { name: 'Team', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Team' })).toBeVisible();
  await axe(page, 'admin team list');
  await page.getByRole('link', { name: 'Add a team member' }).click();
  // A bad email is refused with the error on the field.
  await page.getByLabel('Name', { exact: true }).fill(`${TAG} Grace`);
  await page.getByLabel('Public email (optional)').fill('not-an-email');
  await page.getByRole('button', { name: 'Add team member' }).click();
  await expect(page.getByText('Enter a valid email address, or leave it empty.')).toBeVisible();
  await axe(page, 'admin team form with errors');
  await page.getByLabel('Title', { exact: true }).fill('Board member');
  await page.getByLabel('Short bio', { exact: true }).fill('Grace advises the board on schools and community programs.');
  await page.getByLabel(/Board member \(listed under Board/).check();
  await page.getByLabel(/Named contact/).check();
  await page.getByLabel('Contact for', { exact: true }).selectOption('donor');
  await page.getByLabel('Public email (optional)').fill('grace@example.org');
  await page.getByLabel(/^Photo/).setInputFiles({ name: 'grace.png', mimeType: 'image/png', buffer: await photo(1800, 1400) });
  await page.getByLabel('Show on the public site').check();
  await page.getByRole('button', { name: 'Add team member' }).click();
  await expect(page.getByText('Saved. It’s on the public site now.')).toBeVisible();
  await axe(page, 'admin team member page');

  // Partner with a logo.
  await page.goto('/admin/site/partners/new');
  await page.getByLabel('Name', { exact: true }).fill(`${TAG} Orchard Charities`);
  await page.getByLabel('Website', { exact: true }).fill('orchard.example.org');
  await page.getByLabel(/^Logo/).setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: await photo(800, 400) });
  await page.getByLabel('Show as a partner on the About page').check();
  await page.getByRole('button', { name: 'Add partner' }).click();
  await expect(page.getByText('Saved. It’s on the public site now.')).toBeVisible();

  // Document: a PNG named .pdf is refused, a PDF is accepted.
  await page.goto('/admin/site/documents/new');
  await page.getByLabel('Title', { exact: true }).fill(`${TAG} Annual report`);
  await page.getByLabel('Type', { exact: true }).selectOption('annual_report');
  await page.getByLabel('Year', { exact: true }).fill('2025');
  await page.getByLabel(/^PDF file/).setInputFiles({ name: 'report.pdf', mimeType: 'application/pdf', buffer: await photo(40, 40) });
  await page.getByLabel('Show on the public site').check();
  await page.getByRole('button', { name: 'Add document' }).click();
  await expect(page.getByText('That isn’t a PDF.', { exact: false })).toBeVisible();
  await page.getByLabel(/^PDF file/).setInputFiles({ name: 'report.pdf', mimeType: 'application/pdf', buffer: PDF });
  await page.getByRole('button', { name: 'Add document' }).click();
  await expect(page.getByText('Saved. It’s on the public site now.')).toBeVisible();
  await page.goto('/admin/site/documents');
  await axe(page, 'admin documents list');

  // Public pages, as a visitor.
  const visitor = await context.browser().newContext({ baseURL: page.url().replace(/\/admin.*$/, ''), viewport: { width: 1280, height: 900 } });
  const pub = await visitor.newPage();
  for (const [url, name] of [['/about', 'about'], ['/contact', 'contact'], ['/accountability', 'accountability']]) {
    for (const width of [360, 1280]) {
      await pub.setViewportSize({ width, height: width === 360 ? 800 : 900 });
      const bytes = await firstLoadBytes(pub, url);
      expect(bytes, `${url} first load at ${width}px`).toBeLessThan(1024 * 1024);
      if (width === 1280) await axe(pub, `public ${name}`, 'main');
      await shoot(pub, name);
    }
  }
  await pub.goto('/about');
  await expect(pub.getByRole('heading', { level: 2, name: 'Board' })).toBeVisible();
  await expect(pub.getByRole('heading', { level: 3, name: `${TAG} Grace` })).toBeVisible();
  await expect(pub.getByRole('img', { name: `${TAG} Grace` })).toHaveAttribute('src', /^\/site-media\/team\/\d+-[0-9a-f]{12}\.jpg$/);
  await expect(pub.getByRole('link', { name: `${TAG} Orchard Charities` })).toHaveAttribute('href', 'https://orchard.example.org');
  await pub.goto('/contact');
  await expect(pub.getByText(`Giving and donations: ${TAG} Grace, Board member`)).toBeVisible();
  await pub.goto('/accountability');
  const doc = pub.getByRole('link', { name: `${TAG} Annual report` });
  await expect(doc).toBeVisible();
  const res = await pub.request.get(await doc.getAttribute('href'));
  expect(res.headers()['content-type']).toBe('application/pdf');
  await visitor.close();
});
