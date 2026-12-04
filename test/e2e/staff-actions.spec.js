// Phase 6b staff actions, submitted for real in the browser: an editor
// withdraws a person's consent and removes a photo from /admin/review (each
// through its confirmation page), signs out a lost phone on
// /admin/field-devices, and approves a card's Pijin text on /admin/playbook.
// Each is checked in the database and in what the phone or public view sees.
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Client } = require('pg');
const { test, expect } = require('@playwright/test');
const { createStaffSession } = require('../helpers/staff-session');

test.use({ viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: false });

const STAMP = Date.now();
const AGENT = `phase6b-agent-${STAMP}@example.org`;
const UPLOAD_DIR = path.join(os.tmpdir(), 'srca-e2e-uploads');   // playwright.config.js
const SIZES = ['original', 'web', 'thumb'];
const photoFile = (id, size) => path.join(UPLOAD_DIR, 'photos', size, `${id.toLowerCase()}.jpg`);
let db;
let cardId;

test.beforeAll(async () => {
  db = new Client({ connectionString: process.env.DATABASE_URL_TEST });
  await db.connect();
  await db.query(`INSERT INTO app_user (email, full_name, role) VALUES ($1, 'Phase6b Agent', 'field')`, [AGENT]);
  cardId = (await db.query(
    `INSERT INTO playbook_card (card_code, topic, sort_order) VALUES ($1, 'pricing', 998) RETURNING card_id`,
    [`PB-E${STAMP % 100000}`])).rows[0].card_id;
  await db.query(
    `INSERT INTO playbook_card_text (card_id, lang, title, problem_signs, what_to_say, exercise) VALUES
       ($1, 'en', 'Keep cash apart', 'Mixing money', 'Use two tins', 'Count both tins'),
       ($1, 'pis', 'Seleni blong bisnis seleva (DRAFT, needs SRCA review.)', 'Miksim seleni', 'Iusim tu tin', 'Kaontem tufala tin')`, [cardId]);
});
test.afterAll(async () => {
  await db.query(`DELETE FROM playbook_card WHERE card_id = $1`, [cardId]);
  await db?.end();
});

test('an editor withdraws consent, removes a photo, signs out a phone and approves a Pijin card through the real forms', async ({ page, context, request }) => {
  const problems = [];
  page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => { if (msg.type() === 'error') problems.push(`console: ${msg.text()}`); });

  // ---------- a phone syncs an approved-to-be entry with two photos ----------
  const deviceId = crypto.randomUUID();
  // The phone's session is made the way lib/field-auth.js makes one (random
  // token, only its SHA-256 stored), not through /field/api/login: that
  // allows 10 sign-ins per IP per 15 minutes, and the whole e2e run shares
  // one IP. The sync below proves the token works like a real one.
  const token = crypto.randomBytes(32).toString('base64url');
  const { rows: [{ user_id: agentId }] } = await db.query(`SELECT user_id FROM app_user WHERE email = $1`, [AGENT]);
  await db.query(
    `INSERT INTO field_session (session_id, device_id, user_id, device_label, token_hash, expires_at)
     VALUES ($1, $2, $3, 'Lost Tecno phone', $4, now() + interval '30 days')`,
    [crypto.randomUUID(), deviceId, agentId, crypto.createHash('sha256').update(token).digest('hex')]);
  const { rows: [{ project_id: projectId }] } = await db.query(`SELECT project_id FROM project WHERE slug = 'test-school-literacy'`);
  const consentId = crypto.randomUUID();
  const withPerson = crypto.randomUUID();
  const plain = crypto.randomUUID();
  const entryId = crypto.randomUUID();
  const photo = (id, o) => ({ photo_id: id, width_px: 1600, height_px: 1200, file_bytes: 300000,
    sha256: crypto.randomBytes(32).toString('hex'), consent_ids: [], ...o });
  const sync = await request.post('/field/api/sync', {
    headers: { Authorization: `Bearer ${token}` },
    data: {
      device_id: deviceId,
      consents: [{ consent_id: consentId, person_name: 'Grace Pitu', method: 'verbal', is_minor: false, guardian_name: null,
        allow_website: true, allow_newsletter: true, given_at: '2026-11-20T01:00:00.000Z' }],
      entries: [{
        entry_id: entryId, base_version: 0, entry_type: 'visit', project_id: projectId, business_id: null,
        entry_date: '2026-11-20', people_served: 5, latitude: -9.433, longitude: 159.95, gps_accuracy_m: 12,
        location_source: 'gps', note: 'Phase 6b', recorded_at: '2026-11-20T02:00:00.000Z', metrics: null, story: null,
        photos: [photo(withPerson, { has_people: true, alt_text: 'Grace at the stall', consent_ids: [consentId] }),
          photo(plain, { has_people: false, alt_text: 'Empty stall' })],
      }],
    },
  });
  expect((await sync.json()).results[0].status).toBe('accepted');
  // As if uploaded and confirmed, then approved: both photos are public.
  for (const id of [withPerson, plain]) {
    for (const s of SIZES) { fs.mkdirSync(path.dirname(photoFile(id, s)), { recursive: true }); fs.writeFileSync(photoFile(id, s), 'x'); }
  }
  await db.query(`UPDATE photo SET upload_status = 'uploaded' WHERE entry_id = $1`, [entryId]);
  await db.query(`UPDATE field_entry SET review_status = 'approved' WHERE entry_id = $1`, [entryId]);
  const isPublic = async (id) => (await db.query(`SELECT 1 FROM v_public_photos WHERE photo_id = $1`, [id])).rowCount === 1;
  expect(await isPublic(withPerson)).toBe(true);
  expect(await isPublic(plain)).toBe(true);

  // ---------- an editor's session ----------
  const { rows: [editor] } = await db.query(`SELECT user_id FROM app_user WHERE email = 'editor@example.org'`);
  const staff = await createStaffSession(db, { id: editor.user_id, role: 'editor' }, 'e2e-only-secret');
  await context.addCookies([{ name: staff.name, value: encodeURIComponent(staff.value), domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);

  // ---------- Withdraw consent: link, confirmation page, then the form ----------
  await page.goto(`/admin/review/${entryId}`);
  await page.getByRole('link', { name: 'Withdraw consent for Grace Pitu' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Withdraw consent' })).toBeVisible();
  await expect(page.getByText('1 photo showing them will be removed')).toBeVisible();
  expect(await isPublic(withPerson)).toBe(true);                   // nothing happens before confirming
  await page.getByLabel('Reason (optional)').fill('Asked by phone');
  await page.getByRole('button', { name: 'Withdraw consent' }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/review/${entryId}$`));
  await expect(page.getByRole('status')).toContainText('Consent withdrawn for Grace Pitu. 1 photo removed');
  expect(await isPublic(withPerson)).toBe(false);
  expect(SIZES.map((s) => fs.existsSync(photoFile(withPerson, s)))).toEqual([false, false, false]);
  expect((await db.query(`SELECT withdrawn_by, withdrawn_reason FROM consent_record WHERE consent_id = $1`, [consentId])).rows[0])
    .toEqual({ withdrawn_by: editor.user_id, withdrawn_reason: 'Asked by phone' });

  // ---------- Remove photo (the other one) ----------
  await page.getByRole('link', { name: 'Remove photo (Empty stall)' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Remove photo' })).toBeVisible();
  await page.getByRole('button', { name: 'Remove photo' }).click();
  await expect(page.getByRole('status')).toContainText('Photo removed. It can’t appear publicly.');
  expect(await isPublic(plain)).toBe(false);
  expect(SIZES.map((s) => fs.existsSync(photoFile(plain, s)))).toEqual([false, false, false]);

  // ---------- Sign out a lost phone, from the link in the staff navigation ----------
  // Grouped nav (Dec 2026): Field phones and Playbook are under Field.
  await page.getByRole('navigation', { name: 'Staff navigation' }).locator('summary', { hasText: 'Field' }).click();
  await page.getByRole('navigation', { name: 'Staff navigation' }).getByRole('link', { name: 'Field phones' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Field phones' })).toBeVisible();
  const row = page.getByRole('row').filter({ hasText: AGENT });
  await expect(row).toContainText('Lost Tecno phone');
  await row.getByRole('button', { name: /^Sign out this phone/ }).click();
  await expect(page.getByRole('status')).toContainText('Signed out Phase6b Agent’s phone (Lost Tecno phone)');
  await expect(page.getByRole('row').filter({ hasText: AGENT })).toHaveCount(0);
  const next = await request.post('/field/api/sync', { headers: { Authorization: `Bearer ${token}` }, data: { device_id: deviceId, entries: [] } });
  expect(next.status()).toBe(401);
  expect((await next.json()).code).toBe('revoked');

  // ---------- Approve a Pijin card ----------
  await page.getByRole('navigation', { name: 'Staff navigation' }).locator('summary', { hasText: 'Field' }).click();
  await page.getByRole('navigation', { name: 'Staff navigation' }).getByRole('link', { name: 'Playbook', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Playbook: Pijin text' })).toBeVisible();
  const code = (await db.query(`SELECT card_code FROM playbook_card WHERE card_id = $1`, [cardId])).rows[0].card_code;
  await page.getByRole('link', { name: code, exact: true }).click();
  await page.getByRole('button', { name: `Approve Pijin text of ${code}` }).click();
  // Lands on the next waiting card, or the list (which also has a live count).
  await expect(page.getByRole('status').filter({ hasText: 'Approved the Pijin text of' })).toContainText(`Approved the Pijin text of ${code}`);
  expect((await db.query(`SELECT title FROM playbook_card_text WHERE card_id = $1 AND lang = 'pis'`, [cardId])).rows[0].title)
    .toBe('Seleni blong bisnis seleva');

  // ---------- every action is in the audit log ----------
  const { rows: audit } = await db.query(
    // record_id is text shared by every table (a conflict can have the same
    // number as our card), so match the action too.
    `SELECT action FROM audit_log WHERE user_id = $1 AND record_id = ANY($2)
        AND action IN ('consent_withdrawn', 'photo_removed', 'device_signed_out', 'pis_card_approved') ORDER BY audit_id`,
    [editor.user_id, [consentId, plain, String(cardId),
      (await db.query(`SELECT session_id FROM field_session WHERE device_id = $1`, [deviceId])).rows[0].session_id]]);
  expect(audit.map((a) => a.action)).toEqual(['consent_withdrawn', 'photo_removed', 'device_signed_out', 'pis_card_approved']);

  // ---------- a POST without the CSRF token is refused ----------
  const forged = await page.request.post(`/admin/playbook/${cardId}/approve-pis`, { form: {}, headers: { Origin: 'http://localhost:8099' } });
  expect(forged.status()).toBe(403);

  expect(problems).toEqual([]);
});
