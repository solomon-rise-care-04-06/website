// The university project board (lib/university.js, routes/admin-projects.js,
// the panel on /admin/inquiries/:id) and migration 004.
// Checks every rule the server enforces: applications only for open
// projects before their deadline (and no row when refused), score limits,
// one reviewer never overwriting another, milestone money never above the
// project's funding, release only after an approved report (except
// milestone 1), viewers can't change anything, and each change is audited.
import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb } from './helpers/db.js';
import app from '../app.js';
import poolModule from '../db/pool.js';
import staffSession from './helpers/staff-session.js';
import uni from '../lib/university.js';

const { pool, query } = poolModule;
const { createStaffSession } = staffSession;
const SECRET = process.env.SESSION_SECRET;
const HOST = 'uni.test';
const ORIGIN = `http://${HOST}`;
const STAMP = Date.now();

describe('university helpers (no database)', () => {
  it('releases milestone 1 early, every other only after its report is approved', () => {
    expect(uni.canRelease({ milestone_no: 1, status: 'open' }, 'approved')).toBe(true);
    expect(uni.canRelease({ milestone_no: 2, status: 'open' }, 'approved')).toBe(false);
    expect(uni.canRelease({ milestone_no: 2, status: 'reported' }, 'approved')).toBe(false);
    expect(uni.canRelease({ milestone_no: 2, status: 'approved' }, 'approved')).toBe(true);
    expect(uni.canRelease({ milestone_no: 1, status: 'open' }, 'submitted')).toBe(false);
    expect(uni.canRelease({ milestone_no: 3, status: 'released' }, 'approved')).toBe(false);
  });
});

describeDb('university board', () => {
  const s = {};
  const ids = {};
  const projects = [];
  const contacts = [];

  const get = (p, who = 'editor') => request(app).get(p).set('Host', HOST).set('Cookie', s[who].cookie);
  const post = (p, form = {}, who = 'editor', { csrf = true } = {}) => request(app).post(p).set('Host', HOST).set('Origin', ORIGIN)
    .set('Cookie', s[who].cookie).type('form').send(csrf ? { _csrf: s[who].csrf, ...form } : form);

  const project = async (o = {}) => {
    const id = (await query(`INSERT INTO university_project (title, problem_statement, funding_usd, apply_by, status)
      VALUES ($1, 'A problem.', $2, $3, $4) RETURNING uproject_id`,
    [o.title || `Uni test ${STAMP} ${projects.length}`, o.funding ?? 2000, o.applyBy ?? null, o.status || 'open'])).rows[0].uproject_id;
    projects.push(id);
    return id;
  };
  const contactAndInquiry = async (n) => {
    const cid = (await query(`INSERT INTO contact (email, first_name, last_name, contact_type, consent_to_contact, consent_at)
      VALUES ($1, 'Uni', $2, 'university', true, now()) RETURNING contact_id`, [`uni${n}-${STAMP}@example.edu`, `Test${n}`])).rows[0].contact_id;
    contacts.push(cid);
    const iid = (await query(`INSERT INTO inquiry (contact_id, inquiry_type, message, source_page)
      VALUES ($1, 'university', 'We would like to apply.', '/contact') RETURNING inquiry_id`, [cid])).rows[0].inquiry_id;
    return { cid, iid };
  };
  // createApplication runs on the caller's transaction, as Ash's form will.
  const apply = async (fields, { commit = true } = {}) => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const out = await uni.createApplication(client, fields);
      await client.query(commit && out.ok ? 'COMMIT' : 'ROLLBACK');
      return out;
    } finally { client.release(); }
  };
  const lastAudit = async (action) => (await query(`SELECT * FROM audit_log WHERE action = $1 ORDER BY audit_id DESC LIMIT 1`, [action])).rows[0];

  beforeAll(async () => {
    for (const [email, name, role] of [[`uni-admin-${STAMP}@example.org`, 'Uni Admin', 'admin'], [`uni-viewer-${STAMP}@example.org`, 'Uni Viewer', 'viewer']]) {
      ids[role] = (await query(`INSERT INTO app_user (email, full_name, role) VALUES ($1, $2, $3) RETURNING user_id`, [email, name, role])).rows[0].user_id;
    }
    ids.editor = (await query(`SELECT user_id FROM app_user WHERE email = 'editor@example.org'`)).rows[0].user_id;
    for (const role of ['admin', 'editor', 'viewer']) {
      const made = await createStaffSession(pool, { id: ids[role], role }, SECRET);
      s[role] = { cookie: made.cookie, csrf: made.csrf };
    }
    ids.open = await project({ funding: 2000 });
    ({ cid: ids.contact, iid: ids.inquiry } = await contactAndInquiry(1));
    const out = await apply({ contactId: ids.contact, inquiryId: ids.inquiry, uprojectId: ids.open, teamSize: '4', proposal: 'An offline stock app.' });
    ids.application = out.applicationId;
    ({ iid: ids.plainInquiry } = await contactAndInquiry(2));
  });

  afterAll(async () => {
    await query(`DELETE FROM university_project WHERE uproject_id = ANY($1)`, [projects]);
    await query(`DELETE FROM inquiry WHERE contact_id = ANY($1)`, [contacts]);
    await query(`DELETE FROM contact WHERE contact_id = ANY($1)`, [contacts]);
  });

  describe('createApplication (for the public form)', () => {
    it('adds the application on the caller’s transaction, linked to the inquiry, and audits it', async () => {
      const { rows: [a] } = await query(`SELECT * FROM university_application WHERE application_id = $1`, [ids.application]);
      expect(a).toMatchObject({ uproject_id: ids.open, contact_id: ids.contact, inquiry_id: ids.inquiry, team_size: 4, status: 'submitted' });
      expect((await lastAudit('uapp_create')).details).toEqual({ uproject_id: ids.open, inquiry_id: ids.inquiry });
    });

    it('refuses a closed project and one past its deadline, leaving no row', async () => {
      const closed = await project({ status: 'closed' });
      const late = await project({ applyBy: '2020-01-31' });
      const { cid, iid } = await contactAndInquiry(3);
      const count = async () => Number((await query(`SELECT count(*) FROM university_application WHERE contact_id = $1`, [cid])).rows[0].count);
      expect(await apply({ contactId: cid, inquiryId: iid, uprojectId: closed, proposal: 'x' })).toMatchObject({ ok: false, code: 'closed' });
      expect(await apply({ contactId: cid, inquiryId: iid, uprojectId: late, proposal: 'x' })).toMatchObject({ ok: false, code: 'past_deadline' });
      expect(await apply({ contactId: cid, inquiryId: iid, uprojectId: 2147483000, proposal: 'x' })).toMatchObject({ ok: false, code: 'not_found' });
      expect(await apply({ contactId: cid, inquiryId: iid, uprojectId: ids.open, teamSize: '0', proposal: 'x' })).toMatchObject({ ok: false, code: 'invalid' });
      expect(await apply({ contactId: cid, inquiryId: iid, uprojectId: ids.open, proposal: '   ' })).toMatchObject({ ok: false, code: 'invalid' });
      expect(await count()).toBe(0);
      // Open lists only projects taking applications.
      const open = (await uni.listOpenProjects()).map((p) => p.uproject_id);
      expect(open).toContain(ids.open);
      expect(open).not.toContain(closed);
      expect(open).not.toContain(late);
      expect((await uni.getProject(late)).accepting).toBe(false);
    });
  });

  describe('pages and permissions', () => {
    it('lists active projects, businesses and eligible university projects for a viewer', async () => {
      const funded = await project({ title: 'Funded university work', status: 'funded' });
      const closed = await project({ title: 'Closed university work', status: 'closed' });
      const expired = await project({ title: 'Expired university work', applyBy: '2020-01-31' });
      const res = await get('/admin/projects', 'viewer');
      expect(res.status).toBe(200);
      expect(res.text).toContain('Open projects');
      const businessLink = res.text.match(/href="([^"]+)">Business inquiries<\/a>/)?.[1];
      expect(businessLink).toBe('/admin/inquiries?type=business');
      const businessInquiries = await get(businessLink, 'viewer');
      expect(businessInquiries.status).toBe(200);
      expect(businessInquiries.text).toContain('<option value="business" selected>Business partnership</option>');
      expect(res.text).toContain('href="/admin/projects/university">University applications</a>');
      expect(res.text).toContain('Test School Literacy');
      expect(res.text).toContain('Test Bakery');
      for (const id of [ids.open, funded]) expect(res.text).toContain(`href="/admin/projects/${id}"`);
      for (const id of [closed, expired]) expect(res.text).not.toContain(`href="/admin/projects/${id}"`);
      expect(res.text).not.toContain('Add a university project');
      const directory = (await get('/admin/projects/university', 'viewer')).text;
      expect(directory).not.toContain('Add a university project');
      const projectRow = (id) => directory.match(/<tr>[\s\S]*?<\/tr>/g)
        .find((row) => row.includes(`href="/admin/projects/${id}"`));
      expect(projectRow(ids.open)).toMatch(/data-label="Status">Open\s*<\/td>/);
      expect(projectRow(funded)).toMatch(/data-label="Status">Funded\s*<\/td>/);
      expect(projectRow(expired)).toMatch(/data-label="Status"><span class="review-chip review-chip--yellow">Deadline passed<\/span>\s*<\/td>/);
      expect(directory.indexOf(`href="/admin/projects/${ids.open}"`)).toBeLessThan(directory.indexOf(`href="/admin/projects/${expired}"`));
      const expiredProject = await get(`/admin/projects/${expired}`, 'viewer');
      expect(expiredProject.text).toMatch(/class="admin-intro">\s*<span class="review-chip review-chip--yellow">Deadline passed<\/span>/);
      expect((await get('/admin/projects/university')).text).toContain('Add a university project');
      expect((await post(`/admin/inquiries/${ids.inquiry}/work/approve`)).status).toBe(409);
    });

    it('refuses every change from a viewer (403), and a POST without the CSRF token', async () => {
      const base = `/admin/inquiries/${ids.inquiry}/application`;
      for (const p of ['/admin/projects', `/admin/projects/${ids.open}`, `/admin/projects/${ids.open}/status`,
        `${base}/scores`, `${base}/decide`, `${base}/milestones`]) {
        expect((await post(p, { status: 'closed', title: 'x' }, 'viewer')).status, p).toBe(403);
      }
      expect((await post(`${base}/scores`, { score_1: '5' }, 'editor', { csrf: false })).status).toBe(403);
    });

    it('creates and edits a project, checking every field on the server', async () => {
      const bad = await post('/admin/projects', { title: '', problem_statement: 'p', funding_usd: '12abc', apply_by: '2027-02-30' });
      expect(bad.status).toBe(400);
      expect(bad.text).toContain('Enter an amount in US dollars');
      expect(bad.text).toContain('Enter a date like');
      const ok = await post('/admin/projects', { title: `Created ${STAMP}`, problem_statement: 'Tanks run dry.', funding_usd: '$1,500', apply_by: '2099-01-31', pillar_id: '' });
      expect(ok.status).toBe(303);
      const id = Number(ok.headers.location.split('/').pop());
      projects.push(id);
      expect((await query(`SELECT funding_usd, status FROM university_project WHERE uproject_id = $1`, [id])).rows[0]).toEqual({ funding_usd: '1500.00', status: 'open' });
      expect((await post(`/admin/projects/${id}/status`, { status: 'closed' })).status).toBe(303);
      expect((await lastAudit('uproject_status')).details).toEqual({ from: 'open', to: 'closed' });
      expect((await post(`/admin/projects/${id}/status`, { status: 'archived' })).status).toBe(303);
      expect((await query(`SELECT status FROM university_project WHERE uproject_id = $1`, [id])).rows[0].status).toBe('closed');
    });

    it('shows the panel only on an inquiry with an application', async () => {
      expect((await get(`/admin/inquiries/${ids.inquiry}`, 'viewer')).text).toContain('University application');
      expect((await get(`/admin/inquiries/${ids.inquiry}`, 'viewer')).text).not.toContain('Save my scores');
      expect((await get(`/admin/inquiries/${ids.inquiry}`)).text).toContain('Save my scores');
      expect((await get(`/admin/inquiries/${ids.plainInquiry}`)).text).not.toContain('University application');
    });
  });

  describe('scoring and deciding', () => {
    const scores = (n) => Object.fromEntries([1, 2, 3, 4, 5].map((c) => [`score_${c}`, String(n)]));
    it('refuses a score above the criterion’s maximum, and saves nothing', async () => {
      const res = await post(`/admin/inquiries/${ids.inquiry}/application/scores`, { ...scores(4), score_3: '6' }); // Team Skills is out of 5
      expect(res.status).toBe(303);
      const page = await get(`/admin/inquiries/${ids.inquiry}`);
      expect(page.text).toContain('Team Skills: a number from 0 to 5');
      expect((await query(`SELECT count(*) FROM application_score WHERE application_id = $1`, [ids.application])).rows[0].count).toBe('0');
    });

    it('a second reviewer adds their own scores without touching the first’s', async () => {
      expect((await post(`/admin/inquiries/${ids.inquiry}/application/scores`, { ...scores(4), comment_1: 'Solid plan' })).status).toBe(303);
      expect((await post(`/admin/inquiries/${ids.inquiry}/application/scores`, scores(2), 'admin')).status).toBe(303);
      // The editor saves again: only their rows change.
      expect((await post(`/admin/inquiries/${ids.inquiry}/application/scores`, scores(5))).status).toBe(303);
      const { rows } = await query(`SELECT reviewer_id, sum(score)::float AS total, count(*)::int AS n FROM application_score
        WHERE application_id = $1 GROUP BY reviewer_id ORDER BY reviewer_id`, [ids.application]);
      expect(Object.fromEntries(rows.map((r) => [r.reviewer_id, [r.total, r.n]]))).toEqual({ [ids.admin]: [10, 5], [ids.editor]: [25, 5] });
      expect((await lastAudit('uapp_score')).user_id).toBe(ids.editor);
      const list = await uni.listApplications(ids.open);
      expect(Number(list[0].avg_total)).toBe(17.5);
    });

    it('needs a reason to reject, then approves and refuses a second decision', async () => {
      await post(`/admin/inquiries/${ids.inquiry}/application/decide`, { decision: 'reject', note: '  ' });
      expect((await query(`SELECT status FROM university_application WHERE application_id = $1`, [ids.application])).rows[0].status).toBe('submitted');
      expect((await post(`/admin/inquiries/${ids.inquiry}/application/decide`, { decision: 'approve' })).status).toBe(303);
      expect((await uni.decide({ applicationId: ids.application, decision: 'reject', note: 'late', userId: ids.admin })).ok).toBe(false);
      expect((await lastAudit('uapp_decide')).details).toEqual({ status: 'approved', note: null });
      // Scores are fixed once decided.
      expect((await uni.saveScores({ applicationId: ids.application, reviewerId: ids.admin, scores: { 1: '1' } })).ok).toBe(false);
    });
  });

  describe('milestones and funds', () => {
    const m = async (no) => (await query(`SELECT * FROM milestone WHERE application_id = $1 AND milestone_no = $2`, [ids.application, no])).rows[0];
    it('never promises more than the project’s funding', async () => {
      const add = (title, funding) => post(`/admin/inquiries/${ids.inquiry}/application/milestones`, { milestone_title: title, funding_usd: funding, due_date: '' });
      expect((await add('Plan and parts', '500')).status).toBe(303);
      expect((await add('Prototype', '1500')).status).toBe(303);
      await add('Extra', '0.01'); // 2000.01 > 2000
      expect((await query(`SELECT count(*)::int AS n, sum(funding_usd) AS total FROM milestone WHERE application_id = $1`, [ids.application])).rows[0])
        .toEqual({ n: 2, total: '2000.00' });
      // Lowering the project's funding below what's promised is refused too.
      expect((await uni.saveProject({ uprojectId: ids.open, values: { title: 't', problem_statement: 'p', funding_usd: '1999' }, userId: ids.admin })).ok).toBe(false);
    });

    it('releases milestone 2 only after its report is approved; milestone 1 straight away', async () => {
      const base = `/admin/inquiries/${ids.inquiry}/application/milestones`;
      const two = await m(2);
      const one = await m(1);
      await post(`${base}/${two.milestone_id}/release`);
      expect((await m(2)).status).toBe('open');
      await post(`${base}/${two.milestone_id}/approve`); // no report yet
      expect((await m(2)).status).toBe('open');
      await post(`${base}/${two.milestone_id}/report`, { report: 'Prototype works on the bench.' });
      expect((await m(2)).status).toBe('reported');
      await post(`${base}/${two.milestone_id}/release`);
      expect((await m(2)).status).toBe('reported');
      await post(`${base}/${two.milestone_id}/approve`);
      expect((await m(2))).toMatchObject({ status: 'approved', report_approved_by: ids.editor });
      await post(`${base}/${two.milestone_id}/release`);
      expect((await m(2))).toMatchObject({ status: 'released', released_by: ids.editor });
      // Milestone 1: start-up money, released with no report.
      await post(`${base}/${one.milestone_id}/release`);
      expect((await m(1)).status).toBe('released');
      expect((await lastAudit('milestone_release')).details).toMatchObject({ milestone_no: 1, before_report: true });
      // A milestone id from another application is not found.
      const other = await project();
      const { cid, iid } = await contactAndInquiry(4);
      await apply({ contactId: cid, inquiryId: iid, uprojectId: other, proposal: 'Another team.' });
      expect((await post(`/admin/inquiries/${iid}/application/milestones/${two.milestone_id}/release`)).status).toBe(404);
    });
  });
});

// ---------------------------------------------------------------------------
// Migration 004, in a transaction that is rolled back: take the database back
// to how it was before (old statuses, no CHECKs, no new columns), run the
// migration twice, and compare with srca-website-schema.sql's shape.
// ---------------------------------------------------------------------------
describeDb('migration 004_university_board.sql', () => {
  const ROOT = path.resolve(__dirname, '..');
  const sql = fs.readFileSync(path.join(ROOT, 'db/migrations/004_university_board.sql'), 'utf8');
  const TABLES = ['university_project', 'university_application', 'milestone'];
  const shape = async (c) => ({
    cols: (await c.query(`SELECT table_name, column_name, data_type, is_nullable FROM information_schema.columns
      WHERE table_name = ANY($1) ORDER BY 1, 2`, [TABLES])).rows,
    cons: (await c.query(`SELECT conrelid::regclass::text AS t, conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE conrelid::regclass::text = ANY($1) ORDER BY 1, 2`, [TABLES])).rows,
    rubric: (await c.query(`SELECT name, max_points FROM rubric_criterion ORDER BY name`)).rows,
  });

  it('is one transaction, has a comment saying why, and db:init never runs it', () => {
    expect(sql).toMatch(/^BEGIN;$/m);
    expect(sql).toMatch(/^COMMIT;$/m);
    expect(sql).toMatch(/^-- Why:/m);
    expect(sql).not.toMatch(/^\s*DELETE\s+FROM/im); // archive or map, never delete
    expect(fs.readFileSync(path.join(ROOT, 'scripts/init-db.js'), 'utf8')).not.toMatch(/migrations/);
  });

  it('turns an old database into srca-website-schema.sql’s shape, maps old statuses, and can run twice', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const fromSchema = await shape(client);
      await client.query(`
        ALTER TABLE university_project DROP CONSTRAINT university_project_status_check;
        ALTER TABLE university_application DROP CONSTRAINT university_application_status_check,
          DROP COLUMN inquiry_id, DROP COLUMN decided_by, DROP COLUMN decided_at, DROP COLUMN decision_note;
        ALTER TABLE milestone DROP CONSTRAINT milestone_status_check, DROP COLUMN report_approved_at;
        DELETE FROM rubric_criterion WHERE name IN ('Fit with SRCA''s pillars', 'Sustainability after handoff')
          AND NOT EXISTS (SELECT 1 FROM application_score s WHERE s.criterion_id = rubric_criterion.criterion_id);`);
      const { rows: [p] } = await client.query(`INSERT INTO university_project (title, problem_statement, status) VALUES ('Old', 'p', 'in_progress') RETURNING uproject_id`);
      const { rows: [c] } = await client.query(`INSERT INTO contact (email, contact_type, consent_to_contact) VALUES ('old004@example.edu', 'university', true) RETURNING contact_id`);
      const { rows: [a] } = await client.query(`INSERT INTO university_application (uproject_id, contact_id) VALUES ($1, $2) RETURNING application_id`, [p.uproject_id, c.contact_id]);
      await client.query(`INSERT INTO milestone (application_id, milestone_no, title, status) VALUES ($1, 1, 'Old', 'paid')`, [a.application_id]);
      const body = sql.replace(/^(BEGIN|COMMIT);$/gm, '');
      await client.query(body);
      await client.query(body);
      expect(await shape(client)).toEqual(fromSchema);
      const { rows: [st] } = await client.query(`SELECT p.status AS p, m.status AS m FROM university_project p
        JOIN university_application a USING (uproject_id) JOIN milestone m USING (application_id) WHERE p.uproject_id = $1`, [p.uproject_id]);
      expect(st).toEqual({ p: 'funded', m: 'released' });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
