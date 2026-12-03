// The CRM's AI and email through the real forms, as an admin: run triage,
// change one suggestion, accept the suggested owner (SES is in preview mode
// here, as in every local run: the email is logged, nothing leaves), draft a
// reply, edit it, and send it. Checked in the page and in the database.
// AI_DRIVER is 'fake' (playwright.config.js), so no paid call is made.
const { Client } = require('pg');
const { test, expect } = require('@playwright/test');
const { createStaffSession } = require('../helpers/staff-session');

test.use({ viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: false });

const STAMP = Date.now();
let db;
const made = {};

test.beforeAll(async () => {
  db = new Client({ connectionString: process.env.DATABASE_URL_TEST });
  await db.connect();
  made.admin = (await db.query(
    `INSERT INTO app_user (email, full_name, role) VALUES ($1, 'E2E AI Admin', 'admin') RETURNING user_id`, [`crm-ai-admin-${STAMP}@example.org`])).rows[0].user_id;
  made.org = (await db.query(`INSERT INTO organization (name, country_code) VALUES ($1, 'US') RETURNING org_id`, [`Lagoon Trust ${STAMP}`])).rows[0].org_id;
  made.email = `rua-${STAMP}@example.org`;
  made.contact = (await db.query(
    `INSERT INTO contact (email, first_name, last_name, org_id, role_title, country_code, state_region, consent_to_contact, consent_at)
     VALUES ($1, 'Rua', 'Aitest', $2, 'Trustee', 'US', 'Utah', true, now()) RETURNING contact_id`, [made.email, made.org])).rows[0].contact_id;
  made.inquiry = (await db.query(
    `INSERT INTO inquiry (contact_id, inquiry_type, message, source_page, submitted_at)
     VALUES ($1, 'donor', 'Our trust has a grant round for school books and tuition. Could we talk?', '/get-involved', now() - interval '2 days') RETURNING inquiry_id`,
    [made.contact])).rows[0].inquiry_id;
  await db.query(`INSERT INTO inquiry_pillar SELECT $1, pillar_id FROM pillar WHERE slug = 'education'`, [made.inquiry]);
  // The fake AI suggests the first active staff member: make sure that's
  // someone other than the admin, so the owner email is due.
  made.firstStaff = (await db.query(
    `SELECT user_id, email FROM app_user WHERE is_active AND role IN ('admin', 'editor', 'viewer') ORDER BY user_id LIMIT 1`)).rows[0];
});

test.afterAll(async () => {
  await db.query(`DELETE FROM email_log WHERE inquiry_id = $1 OR contact_id = $2`, [made.inquiry, made.contact]);
  await db.query(`DELETE FROM inquiry WHERE contact_id = $1`, [made.contact]);
  await db.query(`DELETE FROM contact WHERE contact_id = $1`, [made.contact]);
  await db.query(`DELETE FROM organization WHERE org_id = $1`, [made.org]);
  await db?.end();
});

test('an admin runs triage, changes a suggestion, accepts the owner, drafts, edits and sends a reply', async ({ page, context }) => {
  expect(made.firstStaff.user_id).not.toBe(made.admin);
  const problems = [];
  page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => { if (msg.type() === 'error') problems.push(`console: ${msg.text()}`); });
  const staff = await createStaffSession(db, { id: made.admin, role: 'admin' }, 'e2e-only-secret');
  await context.addCookies([{ name: staff.name, value: encodeURIComponent(staff.value), domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);

  await page.goto(`/admin/inquiries/${made.inquiry}`);
  const triage = page.locator('section', { has: page.getByRole('heading', { name: 'AI triage' }) });
  await expect(triage).toContainText('Not triaged yet.');

  // ---------- run triage ----------
  await triage.getByRole('button', { name: 'Run triage' }).click();
  await expect(page.getByRole('status').first()).toHaveText('AI triage done. Accept or change each suggestion.');
  await expect(triage).toContainText('AI: Giving');

  // ---------- change one suggestion (type: Giving -> Funding) ----------
  const typeBox = triage.locator('.crm-suggestion', { has: page.getByRole('heading', { name: 'Type', exact: true }) });
  await typeBox.locator('summary').click();
  await typeBox.getByLabel('New type').selectOption({ label: 'Funding' });
  await typeBox.getByRole('button', { name: 'Save change to type' }).click();
  await expect(page.getByRole('status').first()).toHaveText('Type: changed.');
  await expect(triage).toContainText('Changed to Funding by E2E AI Admin');
  const { rows: [o] } = await db.query(`SELECT field_name, ai_value, staff_value, staff_id FROM ai_override WHERE inquiry_id = $1`, [made.inquiry]);
  expect(o).toEqual({ field_name: 'type', ai_value: 'donor', staff_value: 'funder', staff_id: made.admin });
  expect((await db.query(`SELECT inquiry_type FROM inquiry WHERE inquiry_id = $1`, [made.inquiry])).rows[0].inquiry_type).toBe('funder');

  // ---------- accept the suggested owner: same save, owner emailed ----------
  await triage.getByRole('button', { name: 'Accept owner' }).click();
  await expect(page.getByRole('status').first()).toHaveText('Owner: accepted. The new owner was emailed.');
  expect((await db.query(`SELECT owner_user_id FROM contact WHERE contact_id = $1`, [made.contact])).rows[0].owner_user_id).toBe(made.firstStaff.user_id);
  const { rows: ownerMail } = await db.query(`SELECT to_address, status, subject, ses_message_id FROM email_log WHERE inquiry_id = $1 AND template = 'owner_assigned'`, [made.inquiry]);
  expect(ownerMail).toHaveLength(1);
  expect(ownerMail[0]).toMatchObject({ to_address: made.firstStaff.email, status: 'sent', subject: "You've been assigned: Rua Aitest (Funding)" });
  expect(ownerMail[0].ses_message_id).toMatch(/^preview-/);

  // ---------- draft a reply, edit it, send it ----------
  const reply = page.locator('section', { has: page.getByRole('heading', { name: `Reply to ${made.email}` }) });
  await reply.getByRole('button', { name: 'Draft a reply' }).click();
  await expect(page.getByRole('status').first()).toContainText('Draft written. Edit it, then Send or Copy. Nothing has been sent.');
  const box = page.getByLabel('Reply', { exact: true });
  await expect(box).toHaveValue(/^Hello Rua,\n\n/);
  expect((await db.query(`SELECT status FROM email_log WHERE inquiry_id = $1 AND template = 'reply'`, [made.inquiry])).rows).toEqual([{ status: 'draft' }]);
  await expect(reply.getByRole('button', { name: 'Copy' })).toBeVisible();

  const edited = `${await box.inputValue()}\n\nP.S. Edited by staff before sending.`;
  await box.fill(edited);
  await page.getByLabel('Subject').fill('Your grant round and SRCA');
  await reply.getByRole('button', { name: `Send reply to ${made.email}` }).click();
  await expect(page.getByRole('status').first()).toHaveText(`Reply sent to ${made.email}. Marked as responded.`);
  const { rows: [sent] } = await db.query(
    `SELECT status, subject, body_text, ai_drafted, sent_by, ses_message_id FROM email_log WHERE inquiry_id = $1 AND template = 'reply'`, [made.inquiry]);
  expect(sent).toMatchObject({ status: 'sent', subject: 'Your grant round and SRCA', body_text: edited, ai_drafted: true, sent_by: made.admin });
  expect((await db.query(`SELECT first_response_at FROM inquiry WHERE inquiry_id = $1`, [made.inquiry])).rows[0].first_response_at).not.toBeNull();
  await expect(page.locator('.crm-timeline')).toContainText('Reply: Your grant round and SRCA');

  expect(problems).toEqual([]);
});
