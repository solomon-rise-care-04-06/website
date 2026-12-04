// The contact CRM through its real forms, as an admin: open an inquiry, set
// status and owner, add a note, add a contact at the organization, filter
// the list, and export the filtered list as CSV. Each step is checked in the
// page and in the database (including the audit rows).
const fs = require('fs');
const { Client } = require('pg');
const { test, expect } = require('@playwright/test');
const { createStaffSession } = require('../helpers/staff-session');

test.use({ viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: false });

const STAMP = Date.now();
let db;
const made = { contacts: [] };

test.beforeAll(async () => {
  db = new Client({ connectionString: process.env.DATABASE_URL_TEST });
  await db.connect();
  made.admin = (await db.query(
    `INSERT INTO app_user (email, full_name, role) VALUES ($1, 'E2E CRM Admin', 'admin') RETURNING user_id`, [`crm-e2e-admin-${STAMP}@example.org`])).rows[0].user_id;
  made.editor = (await db.query(`SELECT user_id FROM app_user WHERE email = 'editor@example.org'`)).rows[0].user_id;
  made.org = (await db.query(`INSERT INTO organization (name, country_code) VALUES ($1, 'NZ') RETURNING org_id`, [`Kiwi Water Trust ${STAMP}`])).rows[0].org_id;
  const contact = async (email, first) => {
    const id = (await db.query(
      `INSERT INTO contact (email, first_name, last_name, org_id, role_title, contact_type, consent_to_contact, consent_at)
       VALUES ($1, $2, 'E2ecrm', $3, 'Chair', 'funder', true, now()) RETURNING contact_id`, [email, first, made.org])).rows[0].contact_id;
    made.contacts.push(id);
    return id;
  };
  made.hana = await contact(`hana-${STAMP}@example.org`, 'Hana');
  made.inquiry = (await db.query(
    `INSERT INTO inquiry (contact_id, inquiry_type, message, source_page, submitted_at)
     VALUES ($1, 'funder', 'We could fund two tanks in Malaita.', '/get-involved', now() - interval '9 days') RETURNING inquiry_id`, [made.hana])).rows[0].inquiry_id;
  await db.query(`INSERT INTO inquiry_pillar SELECT $1, pillar_id FROM pillar WHERE slug = 'basic-needs'`, [made.inquiry]);
});

test.afterAll(async () => {
  const { rows } = await db.query(`SELECT contact_id FROM contact WHERE org_id = $1`, [made.org]);
  const ids = rows.map((r) => r.contact_id);
  await db.query(`DELETE FROM email_log WHERE contact_id = ANY($1::int[])`, [ids]);
  await db.query(`DELETE FROM inquiry WHERE contact_id = ANY($1::int[])`, [ids]);
  await db.query(`DELETE FROM contact WHERE contact_id = ANY($1::int[])`, [ids]);
  await db.query(`DELETE FROM organization WHERE org_id = $1`, [made.org]);
  await db?.end();
});

test('an admin works an inquiry through the real forms and exports the filtered list', async ({ page, context }) => {
  const problems = [];
  page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => { if (msg.type() === 'error') problems.push(`console: ${msg.text()}`); });
  const staff = await createStaffSession(db, { id: made.admin, role: 'admin' }, 'e2e-only-secret');
  await context.addCookies([{ name: staff.name, value: encodeURIComponent(staff.value), domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);

  // ---------- open the inquiry from the list ----------
  await page.goto(`/admin/inquiries?q=hana-${STAMP}`);
  const row = page.getByRole('row', { name: /Hana E2ecrm/ });
  await expect(row.locator('[data-label="Waiting"]')).toHaveText(/^\d+ business days$/);
  await expect(page.getByRole('link', { name: /^View \d+ overdue inquir/ })).toHaveAttribute('href', '/admin/inquiries?needs_reply=1');
  await row.getByRole('link', { name: 'Hana E2ecrm' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Hana E2ecrm' })).toBeVisible();
  await expect(page.getByText('We could fund two tanks in Malaita.')).toBeVisible();

  // ---------- status and owner, one Save ----------
  await page.getByLabel('Status', { exact: true }).selectOption({ label: 'In conversation' });
  await page.getByLabel('Owner', { exact: true }).selectOption({ label: 'Test Editor' });
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  // Someone else is now the owner, so they're emailed (crm-ai: owner notification).
  await expect(page.getByRole('status')).toHaveText('Saved: status and owner changed. The new owner was emailed.');
  const { rows: ownerMail } = await db.query(
    `SELECT to_address, status FROM email_log WHERE inquiry_id = $1 AND template = 'owner_assigned'`, [made.inquiry]);
  expect(ownerMail).toEqual([{ to_address: 'editor@example.org', status: 'sent' }]);
  await expect(page.getByText(/New to In conversation by E2E CRM Admin/)).toBeVisible();
  const { rows: [c] } = await db.query(`SELECT status, owner_user_id FROM contact WHERE contact_id = $1`, [made.hana]);
  expect(c).toEqual({ status: 'in_conversation', owner_user_id: made.editor });
  const { rows: [h] } = await db.query(`SELECT changed_by FROM contact_status_history WHERE contact_id = $1 AND to_status = 'in_conversation'`, [made.hana]);
  expect(h.changed_by).toBe(made.admin);

  // ---------- a note ----------
  await page.getByLabel('Add a note').fill('Spoke with Hana; budget due Friday.');
  await page.getByRole('button', { name: 'Add note' }).click();
  await expect(page.getByRole('status')).toHaveText('Note added.');
  await expect(page.locator('.crm-notes').first()).toContainText('Spoke with Hana; budget due Friday.');
  await expect(page.locator('.crm-notes').first()).toContainText('E2E CRM Admin');

  // ---------- a contact at the same organization ----------
  const form = page.getByRole('group', { name: 'Add a contact at this organization' });
  await form.getByLabel('Name').fill('Tama E2ecrm');
  await form.getByLabel('Email').fill(`tama-${STAMP}@example.org`);
  await form.getByLabel('Role (optional)').fill('Treasurer');
  await form.getByRole('button', { name: 'Add contact' }).click();
  await expect(page.getByRole('status')).toHaveText('Contact added to this organization.');
  await expect(page.getByRole('complementary')).toContainText('Tama E2ecrm');
  const { rows: [tama] } = await db.query(`SELECT org_id, role_title FROM contact WHERE email = $1`, [`tama-${STAMP}@example.org`]);
  expect(tama).toEqual({ org_id: made.org, role_title: 'Treasurer' });

  const { rows: audits } = await db.query(
    `SELECT action FROM audit_log WHERE user_id = $1 ORDER BY audit_id`, [made.admin]);
  expect(audits.map((a) => a.action)).toEqual(['crm_status', 'crm_owner', 'crm_note', 'crm_contact_add']);

  // ---------- filter the list ----------
  await page.goto('/admin/inquiries');
  await page.getByLabel('Name or email').fill('E2ecrm');
  await page.getByLabel('Type').selectOption({ label: 'Funding' });
  await page.getByLabel('Status', { exact: true }).selectOption({ label: 'In conversation' });
  await page.getByLabel('Pillar', { exact: true }).selectOption({ label: 'Basic Needs' });
  await page.getByLabel('Owner').selectOption({ label: 'Test Editor' });
  await page.getByLabel('Needs a reply').check();
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect(page).toHaveURL(/type=funder.*status=in_conversation.*pillar=basic-needs.*needs_reply=1/);
  await expect(page.getByRole('heading', { level: 2, name: '1 inquiry match' })).toBeVisible();
  await expect(page.getByRole('row', { name: /Hana E2ecrm/ })).toBeVisible();

  // ---------- export what's shown ----------
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Export CSV/ }).click()]);
  expect(download.suggestedFilename()).toMatch(/^srca-inquiries-\d{4}-\d{2}-\d{2}\.csv$/);
  const csv = fs.readFileSync(await download.path(), 'utf8').replace(/^﻿/, '').trim().split('\r\n');
  expect(csv).toHaveLength(2);
  expect(csv[1]).toContain(`"hana-${STAMP}@example.org"`);
  expect(csv[1]).toContain('"In conversation"');
  const { rows: [exp] } = await db.query(`SELECT details FROM audit_log WHERE user_id = $1 AND action = 'crm_export'`, [made.admin]);
  expect(exp.details).toMatchObject({ rows: 1, filters: { type: 'funder', status: 'in_conversation', pillar: 'basic-needs', needs_reply: '1', q: 'E2ecrm' } });

  expect(problems).toEqual([]);
});
