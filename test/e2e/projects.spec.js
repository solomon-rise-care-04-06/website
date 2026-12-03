// The university project board through its real forms, as an editor:
// a university inquiry arrives with an application (made through
// createApplication on a transaction, the way Ash's public form will),
// then staff find it from /admin/projects, score it, approve it, add two
// milestones, and record, approve and release milestone 1's report.
// Each step is checked in the page and in the database (with audit rows).
const { Client } = require('pg');
const { test, expect } = require('@playwright/test');
const { createStaffSession } = require('../helpers/staff-session');

// lib/university.js loads db/pool.js; point it at the TEST database before
// it's required (createApplication only uses the client passed in).
process.env.DATABASE_URL = process.env.DATABASE_URL_TEST;
const uni = require('../../lib/university');

test.use({ viewport: { width: 1280, height: 900 }, isMobile: false, hasTouch: false });

const STAMP = Date.now();
let db;
const made = {};

test.beforeAll(async () => {
  db = new Client({ connectionString: process.env.DATABASE_URL_TEST });
  await db.connect();
  made.editor = (await db.query(`SELECT user_id FROM app_user WHERE email = 'editor@example.org'`)).rows[0].user_id;
  made.project = (await db.query(`INSERT INTO university_project (title, problem_statement, funding_usd, apply_by)
    VALUES ($1, 'Clinics lose track of vaccine fridge temperatures.', 3000, '2099-06-30') RETURNING uproject_id`, [`Fridge monitor ${STAMP}`])).rows[0].uproject_id;
  made.contact = (await db.query(`INSERT INTO contact (email, first_name, last_name, contact_type, consent_to_contact, consent_at)
    VALUES ($1, 'Lani', 'E2euni', 'university', true, now()) RETURNING contact_id`, [`lani-${STAMP}@example.edu`])).rows[0].contact_id;
  // What the public form does: inquiry, then the application, one transaction.
  await db.query('BEGIN');
  made.inquiry = (await db.query(`INSERT INTO inquiry (contact_id, inquiry_type, university_program, message, source_page)
    VALUES ($1, 'university', 'Example University - IS', 'Our team of four would like the fridge project.', '/contact') RETURNING inquiry_id`, [made.contact])).rows[0].inquiry_id;
  const out = await uni.createApplication(db, { contactId: made.contact, inquiryId: made.inquiry, uprojectId: made.project, teamSize: '4', proposal: 'Cheap sensors that text a nurse when a fridge warms up.' });
  expect(out.ok).toBe(true);
  await db.query('COMMIT');
  made.application = out.applicationId;
});

test.afterAll(async () => {
  await db.query(`DELETE FROM university_project WHERE uproject_id = $1`, [made.project]);
  await db.query(`DELETE FROM inquiry WHERE contact_id = $1`, [made.contact]);
  await db.query(`DELETE FROM contact WHERE contact_id = $1`, [made.contact]);
  await db?.end();
});

test('an editor scores, approves and pays a university application through the real forms', async ({ page, context }) => {
  const problems = [];
  page.on('pageerror', (err) => problems.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => { if (msg.type() === 'error') problems.push(`console: ${msg.text()}`); });
  const staff = await createStaffSession(db, { id: made.editor, role: 'editor' }, 'e2e-only-secret');
  await context.addCookies([{ name: staff.name, value: encodeURIComponent(staff.value), domain: 'localhost', path: '/', httpOnly: true, sameSite: 'Lax' }]);
  const audits = async (action) => (await db.query(`SELECT details FROM audit_log WHERE action = $1 AND record_id = $2 ORDER BY audit_id`,
    [action, String(made.application)])).rows.map((r) => r.details);

  // ---------- from the nav to the project, then the application ----------
  await page.goto('/admin');
  // The menu says "Uni projects" so the staff nav still fits one row at 1280px.
  // Grouped nav (Dec 2026): Uni projects is under Supporters.
  await page.getByRole('navigation', { name: 'Staff navigation' }).locator('summary', { hasText: 'Supporters' }).click();
  await page.getByRole('link', { name: 'Uni projects' }).first().click();
  await expect(page.getByRole('heading', { level: 1, name: 'University projects' })).toBeVisible();
  await page.getByRole('link', { name: `Fridge monitor ${STAMP}` }).click();
  const row = page.getByRole('row', { name: /Lani E2euni/ });
  await expect(row).toContainText('To review');
  await expect(row).toContainText('Not scored');
  await row.getByRole('link', { name: 'Lani E2euni' }).click();
  await expect(page.getByRole('heading', { level: 2, name: 'University application' })).toBeVisible();
  await expect(page.getByText('Cheap sensors that text a nurse')).toBeVisible();

  // ---------- score: one too high first (refused), then right ----------
  const scores = { 'Feasibility (0 to 10)': '8', 'Impact (0 to 10)': '9', 'Team Skills (0 to 5)': '6', 'Fit with SRCA\'s pillars (0 to 5)': '4', 'Sustainability after handoff (0 to 5)': '3.5' };
  for (const [label, value] of Object.entries(scores)) await page.getByLabel(label, { exact: true }).fill(value);
  // The browser's own max check would stop the form; turn it off to show the server refuses it too.
  await page.locator('form[action$="/application/scores"]').evaluate((f) => { f.noValidate = true; });
  await page.getByRole('button', { name: 'Save my scores' }).click();
  await expect(page.getByRole('alert')).toContainText('Team Skills: a number from 0 to 5');
  await expect(page.getByLabel('Team Skills (0 to 5)', { exact: true })).toHaveValue('6'); // kept what was typed
  await page.getByLabel('Team Skills (0 to 5)', { exact: true }).fill('5');
  await page.getByLabel('Comment on Impact (optional)').fill('Saves vaccines.');
  await page.getByRole('button', { name: 'Save my scores' }).click();
  await expect(page.getByRole('status')).toHaveText('Your scores are saved: 29.5 of 35.');
  await expect(page.getByRole('row', { name: /Test Editor/ })).toContainText('29.5');
  expect((await db.query(`SELECT count(*)::int AS n FROM application_score WHERE application_id = $1 AND reviewer_id = $2`, [made.application, made.editor])).rows[0].n).toBe(5);

  // ---------- reject needs a reason; approve ----------
  await page.getByRole('button', { name: 'Reject application' }).click();
  await expect(page.getByRole('alert')).toContainText('Give a reason for rejecting');
  await page.getByRole('button', { name: 'Approve application' }).click();
  await expect(page.getByRole('status')).toHaveText('Application approved. Add its milestones below.');
  expect(await audits('uapp_decide')).toEqual([{ status: 'approved', note: null }]);

  // ---------- two milestones (a third would go over the $3,000) ----------
  const addMilestone = async (title, funding) => {
    await page.getByLabel('Title', { exact: true }).fill(title);
    await page.getByLabel('Funding (US dollars)').fill(funding);
    await page.getByRole('button', { name: 'Add milestone' }).click();
  };
  await addMilestone('Parts and plan', '600');
  await expect(page.getByRole('status')).toHaveText('Milestone 1 added.');
  await addMilestone('Pilot in two clinics', '2400');
  await expect(page.getByRole('status')).toHaveText('Milestone 2 added.');
  await addMilestone('Extra', '1');
  await expect(page.getByRole('alert')).toContainText('more than the project’s $3,000');

  // ---------- milestone 1: report, approve, release ----------
  await page.getByLabel('Progress report for milestone 1').fill('Parts bought; plan agreed with the clinic nurses.');
  await page.getByRole('button', { name: 'Record report for milestone 1' }).click();
  await expect(page.getByRole('status')).toContainText('Progress report recorded for milestone 1');
  await page.getByRole('button', { name: 'Approve report for milestone 1' }).click();
  await expect(page.getByRole('status')).toContainText('Milestone 1’s report approved');
  // Milestone 2 has no approved report, so it has no Release button.
  await expect(page.getByRole('button', { name: 'Release $2,400 for milestone 2' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Release $600 for milestone 1' }).click();
  await expect(page.getByRole('status')).toHaveText('Milestone 1’s funds are marked as released.');
  await expect(page.getByText('Funds released')).toBeVisible();

  const { rows } = await db.query(`SELECT milestone_no, status, funding_usd, report_approved_by, released_by FROM milestone
    WHERE application_id = $1 ORDER BY milestone_no`, [made.application]);
  expect(rows).toEqual([
    { milestone_no: 1, status: 'released', funding_usd: '600.00', report_approved_by: made.editor, released_by: made.editor },
    { milestone_no: 2, status: 'open', funding_usd: '2400.00', report_approved_by: null, released_by: null },
  ]);
  const { rows: steps } = await db.query(`SELECT action FROM audit_log WHERE table_name = 'milestone'
    AND record_id IN (SELECT milestone_id::text FROM milestone WHERE application_id = $1) ORDER BY audit_id`, [made.application]);
  expect(steps.map((r) => r.action)).toEqual(['milestone_add', 'milestone_add', 'milestone_report', 'milestone_approve', 'milestone_release']);
  expect(problems).toEqual([]);
});
