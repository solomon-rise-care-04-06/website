// Field review flags in a real browser. A field agent syncs one entry whose
// GPS is far from its project (entry_gps_far, yellow) with a photo of
// people and no consent (photo_missing_consent, red); both alerts are raised
// by the real sync (lib/alerts.js, unchanged). Then, as an editor:
//  - the list shows ONE red "Flagged" chip on that row, on one line and
//    inside its cell at 360 and 1280 px;
//  - the entry page lists both reasons in plain words with what to do;
//  - no raw rule_key appears on either page; axe passes on both.
// With FLAG_SHOT_DIR set, saves both pages at 360 and 1280 px.
const path = require('path');
const crypto = require('crypto');
const { Client } = require('pg');
const { test, expect } = require('@playwright/test');
const AxeBuilder = require('@axe-core/playwright').default;
const { createStaffSession } = require('../helpers/staff-session');

const SHOTS = process.env.FLAG_SHOT_DIR;
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const RULE_KEYS = ['entry_gps_far', 'revenue_spike', 'duplicate_photo', 'photo_missing_consent', 'unresolved_conflict', 'review_queue_stale'];
let db;
const entryId = crypto.randomUUID();

test.beforeAll(async () => { db = new Client({ connectionString: process.env.DATABASE_URL_TEST }); await db.connect(); });
test.afterAll(async () => {
  await db.query(`DELETE FROM alert WHERE entity_id = $1 OR entity_id IN (SELECT photo_id::text FROM photo WHERE entry_id = $2::uuid)`, [entryId, entryId]);
  await db.end();
});

async function axe(page, name) {
  const res = await new AxeBuilder({ page }).withTags(TAGS).exclude('nav[aria-label="Staff navigation"]').analyze();
  expect(res.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`), name).toEqual([]);
}
async function noRuleKeys(page, name) {
  const html = await page.content();
  for (const key of RULE_KEYS) {
    expect(html, `${key} on ${name}`).not.toContain(key);
    expect(html, `${key} on ${name}`).not.toContain(key.replace(/_/g, ' '));
  }
}
async function shoot(page, name) {
  const width = page.viewportSize().width;
  const sw = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(sw, `${name} at ${width}px scrolls sideways`).toBeLessThanOrEqual(width);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `review-flags-${name}-${width}.png`), fullPage: true });
}

test('one chip per row on the list; plain reasons with what to do on the entry', async ({ page, context, request }) => {
  const email = `flags-agent-${Date.now()}@example.org`;
  await db.query(`INSERT INTO app_user (email, full_name, role) VALUES ($1, 'Flags Agent', 'field')`, [email]);
  const deviceId = crypto.randomUUID();
  const { token } = await (await request.post('/field/api/login', {
    data: { email, password: 'test-only-password', code: '000000', device_id: deviceId },
  })).json();
  const { rows: [{ project_id: projectId }] } = await db.query(`SELECT project_id FROM project WHERE slug = 'test-school-literacy'`);
  const sync = await request.post('/field/api/sync', { headers: { Authorization: `Bearer ${token}` }, data: {
    device_id: deviceId,
    entries: [{
      entry_id: entryId, base_version: 0, entry_type: 'visit', project_id: projectId, business_id: null,
      entry_date: '2026-11-20', people_served: 5, latitude: -9.75, longitude: 159.95, gps_accuracy_m: 10,
      location_source: 'gps', note: 'Flag check', recorded_at: '2019-06-01T02:00:00.000Z', metrics: null, story: null,
      photos: [{ photo_id: crypto.randomUUID(), width_px: 1600, height_px: 1200, file_bytes: 300000,
        sha256: crypto.randomBytes(32).toString('hex'), has_people: true, alt_text: 'People at the school', consent_ids: [] }],
    }],
  } });
  expect(sync.ok()).toBe(true);

  const { rows: [editor] } = await db.query(`SELECT user_id FROM app_user WHERE email = 'editor@example.org'`);
  const staff = await createStaffSession(db, { id: editor.user_id, role: 'editor' }, 'e2e-only-secret');
  await context.addCookies([{ name: staff.name, value: encodeURIComponent(staff.value), domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);

  for (const width of [360, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/admin/review?status=pending');
    const row = page.locator('tr', { has: page.locator(`a[href="/admin/review/${entryId}"]`) });
    const chips = row.locator('.review-chip');
    await expect(chips).toHaveCount(1);
    const chip = chips.first();
    await expect(chip).toHaveClass(/review-chip--red/);
    await expect(chip).toHaveText('FlaggedFlagged: 2 checks, 1 serious');
    await expect(chip).toHaveAttribute('title', /Photo shows people but has no consent attached\.[\s\S]*Entry GPS is \d+\.\d km from/);
    // One line, inside its cell.
    const [c, cell] = [await chip.boundingBox(), await chip.locator('xpath=ancestor::td[1]').boundingBox()];
    expect(await chip.evaluate((el) => getComputedStyle(el).whiteSpace)).toBe('nowrap');
    expect(c.height, `chip height at ${width}px`).toBeLessThan(40);
    expect(c.x + c.width, `chip inside its cell at ${width}px`).toBeLessThanOrEqual(cell.x + cell.width + 0.5);
    await noRuleKeys(page, `list at ${width}px`);
    if (width === 1280) await axe(page, 'review list');
    await row.scrollIntoViewIfNeeded();
    await shoot(page, 'list');

    await page.goto(`/admin/review/${entryId}`);
    const reasons = page.locator('section', { has: page.getByRole('heading', { level: 2, name: 'Why this entry is flagged' }) });
    await expect(reasons.locator('li')).toHaveCount(2);
    await expect(reasons.locator('li').nth(0)).toContainText(/Serious\s*Photo of people without consent/);
    await expect(reasons.locator('li').nth(0)).toContainText('Remove the photo, or ask the field agent to record consent.');
    await expect(reasons.locator('li').nth(1)).toContainText(/Check\s*Location far from the place/);
    await expect(reasons.locator('li').nth(1)).toContainText(/Entry GPS is \d+\.\d km from/);
    await expect(reasons.locator('li').nth(1)).toContainText('Check the location, or ask the field agent where they were.');
    await expect(page.getByRole('link', { name: '2 checks, 1 serious' })).toHaveAttribute('href', '#flags');
    await noRuleKeys(page, `entry at ${width}px`);
    if (width === 1280) await axe(page, 'review entry');
    await shoot(page, 'entry');
  }
});
