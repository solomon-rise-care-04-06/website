// /admin/inquiries (the contact CRM): business-day math, filters, the record
// timeline for a repeat submitter, editing with audit rows, permissions,
// CSRF/origin refusals, and the admin-only CSV export.
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb } from './helpers/db.js';
import app from '../app.js';
import poolModule from '../db/pool.js';
import staffSession from './helpers/staff-session.js';
import crm from '../lib/crm.js';

const { pool, query } = poolModule;
const { createStaffSession } = staffSession;
const SECRET = process.env.SESSION_SECRET;
const HOST = 'crm.test';
const ORIGIN = `http://${HOST}`;

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------
describe('business days (Honiara dates, Mon-Fri)', () => {
  // Honiara is UTC+11: 2026-11-30T01:00Z is Monday 30 Nov, 12:00 in Honiara.
  const mon = '2026-11-30T01:00:00Z';
  it('counts weekdays after the day it arrived, skipping the weekend', () => {
    expect(crm.businessDaysBetween(mon, mon)).toBe(0);
    expect(crm.businessDaysBetween(mon, '2026-12-04T01:00:00Z')).toBe(4); // Fri
    expect(crm.businessDaysBetween(mon, '2026-12-06T01:00:00Z')).toBe(4); // Sun: weekend adds nothing
    expect(crm.businessDaysBetween(mon, '2026-12-07T01:00:00Z')).toBe(5); // next Mon
    expect(crm.businessDaysBetween(mon, '2026-12-08T01:00:00Z')).toBe(6); // next Tue
  });
  it('a Saturday arrival starts counting on Monday', () => {
    const sat = '2026-11-28T01:00:00Z';
    expect(crm.businessDaysBetween(sat, '2026-11-29T23:00:00Z')).toBe(1); // Mon 30 Nov, 10:00 Honiara
    expect(crm.businessDaysBetween(sat, '2026-12-04T01:00:00Z')).toBe(5);
  });
  it('uses the Honiara date, not UTC', () => {
    // 2026-11-29T14:00Z is Monday 1:00 in Honiara (still Sunday in UTC).
    expect(crm.businessDaysBetween('2026-11-27T01:00:00Z', '2026-11-29T14:00:00Z')).toBe(1);
  });
  it('needs a reply after MORE than 5 business days, unless answered or spam', () => {
    expect(crm.needsReply({ submittedAt: mon, now: new Date('2026-12-07T01:00:00Z') })).toBe(false); // exactly 5
    expect(crm.needsReply({ submittedAt: mon, now: new Date('2026-12-08T01:00:00Z') })).toBe(true);
    expect(crm.needsReply({ submittedAt: mon, firstResponseAt: mon, now: new Date('2026-12-08T01:00:00Z') })).toBe(false);
    expect(crm.needsReply({ submittedAt: mon, isSpam: true, now: new Date('2026-12-08T01:00:00Z') })).toBe(false);
  });
});

describe('filters and CSV cells', () => {
  it('keeps only known filter values', () => {
    expect(crm.parseFilters({ type: 'funder', status: 'bogus', pillar: 'education', owner: '7', needs_reply: '1', spam: '1', q: '  maya ', extra: 'x' }))
      .toEqual({ type: 'funder', pillar: 'education', owner: '7', needs_reply: '1', spam: '1', q: 'maya' });
    expect(crm.parseFilters({ type: "donor' OR 1=1", owner: '-1', pillar: 'a b', q: ['x', 'y'] })).toEqual({ q: 'x' });
    expect(crm.parseFilters({ owner: 'none' })).toEqual({ owner: 'none' });
    expect(crm.pageOf({ page: 'abc' })).toBe(1);
    expect(crm.pageOf({ page: '3' })).toBe(3);
  });
  it('neutralises spreadsheet formulas and quotes every cell', () => {
    expect(crm.csvCell('=HYPERLINK("http://x")')).toBe(`"'=HYPERLINK(""http://x"")"`);
    expect(crm.csvCell('+1 555')).toBe(`"'+1 555"`);
    expect(crm.csvCell('-2')).toBe(`"'-2"`);
    expect(crm.csvCell('@SUM(A1)')).toBe(`"'@SUM(A1)"`);
    expect(crm.csvCell('\tcmd')).toBe(`"'\tcmd"`);
    expect(crm.csvCell('Maya Chen')).toBe('"Maya Chen"');
    expect(crm.csvCell(null)).toBe('""');
    expect(crm.csvCell(42)).toBe('"42"');
  });
});

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------
describeDb('/admin/inquiries', () => {
  const s = {}; // role -> { cookie, csrf }
  const ids = {};
  const contacts = [];
  let orgId;

  const get = (path, who = 'editor') => request(app).get(path).set('Host', HOST).set('Cookie', s[who].cookie);
  const post = (path, form = {}, who = 'editor') => request(app).post(path).set('Host', HOST).set('Origin', ORIGIN)
    .set('Cookie', s[who].cookie).type('form').send({ _csrf: s[who].csrf, ...form });

  const contact = async (email, first, last, o = {}) => {
    const id = (await query(
      `INSERT INTO contact (email, first_name, last_name, org_id, role_title, contact_type, consent_to_contact, consent_at)
       VALUES ($1, $2, $3, $4, $5, $6, true, now()) RETURNING contact_id`,
      [email, first, last, o.org ?? null, o.role ?? null, o.type ?? 'donor'])).rows[0].contact_id;
    contacts.push(id);
    return id;
  };
  const inquiry = async (cid, type, when, msg, o = {}) => {
    const id = (await query(
      `INSERT INTO inquiry (contact_id, inquiry_type, message, source_page, submitted_at, is_spam, first_response_at)
       VALUES ($1, $2, $3, '/get-involved', $4, $5, $6) RETURNING inquiry_id`,
      [cid, type, msg, when, o.spam ?? false, o.responded ?? null])).rows[0].inquiry_id;
    await query(`INSERT INTO inquiry_pillar SELECT $1, pillar_id FROM pillar WHERE slug = ANY($2)`, [id, o.pillars ?? ['education']]);
    return id;
  };
  const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString();
  const lastAudit = async (action) => (await query(
    `SELECT * FROM audit_log WHERE action = $1 ORDER BY audit_id DESC LIMIT 1`, [action])).rows[0];

  beforeAll(async () => {
    for (const [email, name, role] of [['crm-admin@example.org', 'CRM Admin', 'admin'], ['crm-viewer@example.org', 'CRM Viewer', 'viewer']]) {
      await query(`INSERT INTO app_user (email, full_name, role) VALUES ($1, $2, $3) ON CONFLICT (email) DO NOTHING`, [email, name, role]);
    }
    const { rows: [u] } = await query(`SELECT
      (SELECT user_id FROM app_user WHERE email = 'crm-admin@example.org') AS admin,
      (SELECT user_id FROM app_user WHERE email = 'crm-viewer@example.org') AS viewer,
      (SELECT user_id FROM app_user WHERE email = 'editor@example.org') AS editor,
      (SELECT user_id FROM app_user WHERE email = 'agent@example.org') AS field`);
    Object.assign(ids, u);
    for (const role of ['admin', 'editor', 'viewer', 'field']) {
      const made = await createStaffSession(pool, { id: ids[role], role }, SECRET);
      s[role] = { cookie: made.cookie, csrf: made.csrf };
    }

    orgId = (await query(`INSERT INTO organization (name, country_code) VALUES ('CRM Test Foundation', 'US') RETURNING org_id`)).rows[0].org_id;
    ids.maya = await contact('maya.crm@example.org', 'Maya', 'Crmtest', { org: orgId, role: 'Program officer', type: 'funder' });
    ids.leo = await contact('leo.crm@example.org', 'Leo', 'Crmtest', { org: orgId, role: 'Grants manager', type: 'funder' });
    ids.sam = await contact('sam.crm@example.org', 'Sam', 'Crmtest', {});
    ids.spammer = await contact('spam.crm@example.org', 'Spam', 'Crmtest', { type: 'other' });
    // Maya wrote twice (one contact, two inquiries); the new one is 10 days old.
    ids.mayaOld = await inquiry(ids.maya, 'funder', daysAgo(30), 'First note about water tanks.', { pillars: ['basic-needs'], responded: daysAgo(29) });
    ids.mayaNew = await inquiry(ids.maya, 'funder', daysAgo(10), 'Following up =SUM(A1) on the tanks.', { pillars: ['basic-needs', 'education'] });
    ids.samInq = await inquiry(ids.sam, 'donor', daysAgo(0), 'Books for the library.', { pillars: ['education'] });
    ids.spamInq = await inquiry(ids.spammer, 'other', daysAgo(1), 'Claim your prize', { spam: true });
    await query(`INSERT INTO email_log (template, to_address, contact_id, inquiry_id, subject, status, sent_at)
                 VALUES ('auto_reply', 'maya.crm@example.org', $1, $2, 'We received your inquiry', 'sent', now() - interval '10 days')`, [ids.maya, ids.mayaNew]);
  });

  afterAll(async () => {
    const { rows: work } = await query(`SELECT project_id, business_id FROM inquiry_work JOIN inquiry USING (inquiry_id) WHERE contact_id = ANY($1)`, [contacts]);
    await query(`DELETE FROM email_log WHERE contact_id = ANY($1) OR to_address LIKE '%.crm@example.org'`, [contacts]);
    await query(`DELETE FROM inquiry WHERE contact_id = ANY($1)`, [contacts]);
    await query(`DELETE FROM business WHERE business_id = ANY($1)`, [work.map((row) => row.business_id)]);
    await query(`DELETE FROM project WHERE project_id = ANY($1)`, [work.map((row) => row.project_id)]);
    await query(`DELETE FROM contact WHERE org_id = $1 OR contact_id = ANY($2)`, [orgId, contacts]);
    await query(`DELETE FROM organization WHERE org_id = $1`, [orgId]);
  });

  // One per row: the row header's link (each row also has an "Open inquiry"
  // link for the phone card layout, to the same place).
  const names = (html) => [...html.matchAll(/<th scope="row">\s*<a class="srca-link" href="\/admin\/inquiries\/(\d+)"/g)].map((m) => Number(m[1]));

  it('list: in the staff shell, spam hidden by default, overdue shortcut and waiting time', async () => {
    const res = await get('/admin/inquiries');
    expect(res.status).toBe(200);
    expect(res.text).toContain('class="admin-header admin-header--staff"'); // Ash's header (#75)
    expect(res.text).toContain('<main id="main" class="admin-main">');
    expect(res.text).toContain('href="/css/admin.css');
    expect(res.text).not.toContain('admin-field-legacy');
    const listed = names(res.text);
    expect(listed).toEqual(expect.arrayContaining([ids.mayaNew, ids.mayaOld, ids.samInq]));
    expect(listed).not.toContain(ids.spamInq);
    expect(res.text).toMatch(/href="\/admin\/inquiries\?needs_reply=1">View \d+ overdue inquir(?:y|ies)<\/a>/);
    expect(res.text).toMatch(/data-label="Waiting">\d+ business days<\/td>/);
    expect(res.text).not.toContain('Needs a reply</span>');

    const withSpam = await get('/admin/inquiries?spam=1');
    expect(names(withSpam.text)).toContain(ids.spamInq);
  });

  it('filters: type, status, pillar, owner, needs a reply, search', async () => {
    const only = async (qs) => names((await get(`/admin/inquiries?${qs}&q=Crmtest`)).text);
    expect(await only('type=donor')).toEqual([ids.samInq]);
    expect(await only('pillar=basic-needs')).toEqual([ids.mayaNew, ids.mayaOld]);
    const overdue = await get('/admin/inquiries?needs_reply=1&q=Crmtest');
    expect(names(overdue.text)).toEqual([ids.mayaNew]);
    expect(overdue.text).toContain('<a class="srca-button srca-button--secondary" href="/admin/inquiries">Clear filters</a>');
    expect(overdue.text).not.toContain('crm-overdue');
    expect(await only('status=new')).toEqual(expect.arrayContaining([ids.mayaNew, ids.samInq]));
    expect(await only('status=closed')).toEqual([]);
    expect(names((await get('/admin/inquiries?q=sam.crm@')).text)).toEqual([ids.samInq]);
    expect(names((await get('/admin/inquiries?q=%25')).text)).toEqual([]); // % is literal, not a wildcard
    await query(`UPDATE contact SET owner_user_id = $2 WHERE contact_id = $1`, [ids.sam, ids.editor]);
    expect(await only(`owner=${ids.editor}`)).toEqual([ids.samInq]);
    expect(await only('owner=none')).not.toContain(ids.samInq);
    await query(`UPDATE contact SET owner_user_id = NULL WHERE contact_id = $1`, [ids.sam]);
  });

  it('SQL needs-reply agrees with the JS rule', async () => {
    const { rows } = await crm.listInquiries({ filters: { q: 'Crmtest', spam: '1' } });
    for (const r of rows) {
      expect(r.needs_reply).toBe(crm.needsReply({ submittedAt: r.submitted_at, firstResponseAt: r.first_response_at, isSpam: r.is_spam }));
      if (!r.first_response_at) expect(r.waiting_days).toBe(crm.businessDaysBetween(r.submitted_at, new Date()));
    }
  });

  it('record: repeat submitter shows both inquiries, email, details and the organization', async () => {
    const res = await get(`/admin/inquiries/${ids.mayaNew}`);
    expect(res.status).toBe(200);
    expect(res.text).toContain('2 inquiries from this address');
    expect(res.text).toContain('(this inquiry)');
    expect(res.text).toContain(`href="/admin/inquiries/${ids.mayaOld}"`);
    expect(res.text).toContain('First note about water tanks.');
    expect(res.text).toContain('Receipt email: We received your inquiry');
    expect(res.text).toContain('CRM Test Foundation');
    expect(res.text).toContain('Leo Crmtest');
    expect(res.text).toContain('Needs a reply</span>');
    for (const label of ['Consent to contact', 'Newsletter', 'Source page', 'Region', 'Pillars', 'Support']) expect(res.text).toContain(`<dt>${label}</dt>`);
    expect((await get('/admin/inquiries/999999999')).status).toBe(404);
  });

  it('status + owner: one Save, history via the trigger (changed_by set), audit rows', async () => {
    const res = await post(`/admin/inquiries/${ids.mayaNew}/contact`, { status: 'in_conversation', owner: String(ids.editor) });
    expect(res.status).toBe(303);
    const { rows: [c] } = await query(`SELECT status, owner_user_id FROM contact WHERE contact_id = $1`, [ids.maya]);
    expect(c).toEqual({ status: 'in_conversation', owner_user_id: ids.editor });
    const { rows: [h] } = await query(`SELECT from_status, to_status, changed_by FROM contact_status_history WHERE contact_id = $1 ORDER BY history_id DESC LIMIT 1`, [ids.maya]);
    expect(h).toEqual({ from_status: 'new', to_status: 'in_conversation', changed_by: ids.editor });
    expect((await lastAudit('crm_status')).details).toMatchObject({ from: 'new', to: 'in_conversation' });
    expect((await lastAudit('crm_owner')).details).toMatchObject({ from: null, to: ids.editor });

    const page = await get(`/admin/inquiries/${ids.mayaNew}`);
    expect(page.text).toContain('Saved: status and owner changed.');
    expect(page.text).toMatch(/New to <strong>In conversation<\/strong> by Test Editor/);

    const bad = await post(`/admin/inquiries/${ids.mayaNew}/contact`, { status: 'in_conversation', owner: String(ids.field) });
    expect(bad.status).toBe(400); // a field agent can't own a contact
    expect((await post(`/admin/inquiries/${ids.mayaNew}/contact`, { status: 'bogus', owner: '' })).status).toBe(400);
  });

  it('mark responded, notes and org contacts write audit rows', async () => {
    expect((await post(`/admin/inquiries/${ids.mayaNew}/responded`)).status).toBe(303);
    expect((await query(`SELECT first_response_at FROM inquiry WHERE inquiry_id = $1`, [ids.mayaNew])).rows[0].first_response_at).not.toBeNull();
    expect((await lastAudit('crm_responded')).record_id).toBe(String(ids.mayaNew));

    expect((await post(`/admin/inquiries/${ids.mayaNew}/notes`, { body: 'Sent the budget.' })).status).toBe(303);
    expect((await post(`/admin/inquiries/${ids.mayaNew}/notes`, { body: 'Called back.' })).status).toBe(303);
    const page = (await get(`/admin/inquiries/${ids.mayaNew}`)).text;
    expect(page.indexOf('Called back.')).toBeLessThan(page.indexOf('Sent the budget.')); // newest first
    expect(page).toContain('Test Editor ·');
    expect((await lastAudit('crm_note')).details).toMatchObject({ contact_id: ids.maya });
    expect((await post(`/admin/inquiries/${ids.mayaNew}/notes`, { body: '   ' })).status).toBe(400);

    const add = await post(`/admin/inquiries/${ids.mayaNew}/org-contacts`, { name: 'Ana Crmtest', email: 'ana.crm@example.org', role: 'Treasurer' });
    expect(add.status).toBe(303);
    const { rows: [ana] } = await query(`SELECT contact_id, org_id, role_title FROM contact WHERE email = 'ana.crm@example.org'`);
    expect(ana).toMatchObject({ org_id: orgId, role_title: 'Treasurer' });
    contacts.push(ana.contact_id);
    expect((await lastAudit('crm_contact_add')).record_id).toBe(String(ana.contact_id));
    expect((await get(`/admin/inquiries/${ids.mayaNew}`)).text).toContain('Ana Crmtest');
    const dupe = await post(`/admin/inquiries/${ids.mayaNew}/org-contacts`, { name: 'Ana Again', email: 'ANA.crm@example.org' });
    expect(dupe.status).toBe(400);
    expect(dupe.text).toContain('already a contact at this organization');
    expect((await post(`/admin/inquiries/${ids.samInq}/org-contacts`, { name: 'X', email: 'x.crm@example.org' })).status).toBe(400); // no org
  });

  it('viewer reads but cannot edit; field staff cannot read', async () => {
    const page = await get(`/admin/inquiries/${ids.mayaNew}`, 'viewer');
    expect(page.status).toBe(200);
    expect(page.text).toContain('You have read-only access.');
    expect(page.text).not.toContain('/notes"');
    expect(page.text).not.toContain('Export CSV');
    for (const path of ['contact', 'responded', 'notes', 'org-contacts']) {
      expect((await post(`/admin/inquiries/${ids.samInq}/${path}`, { status: 'closed', body: 'x', name: 'x', email: 'v.crm@example.org' }, 'viewer')).status).toBe(403);
    }
    expect((await query(`SELECT status FROM contact WHERE contact_id = $1`, [ids.sam])).rows[0].status).toBe('new');
    expect((await get('/admin/inquiries', 'field')).status).not.toBe(200);
  });

  it('POSTs without the CSRF token or from another origin are refused', async () => {
    const url = `/admin/inquiries/${ids.samInq}/notes`;
    const noToken = await request(app).post(url).set('Host', HOST).set('Origin', ORIGIN).set('Cookie', s.editor.cookie).type('form').send({ body: 'x' });
    expect(noToken.status).toBe(403);
    const wrongToken = await request(app).post(url).set('Host', HOST).set('Origin', ORIGIN).set('Cookie', s.editor.cookie).type('form').send({ body: 'x', _csrf: 'nope' });
    expect(wrongToken.status).toBe(403);
    const otherOrigin = await request(app).post(url).set('Host', HOST).set('Origin', 'https://evil.example').set('Cookie', s.editor.cookie).type('form').send({ body: 'x', _csrf: s.editor.csrf });
    expect(otherOrigin.status).toBe(403);
    const noOrigin = await request(app).post('/admin/inquiries/export').set('Host', HOST).set('Cookie', s.admin.cookie).type('form').send({ _csrf: s.admin.csrf });
    expect(noOrigin.status).toBe(403);
    expect((await query(`SELECT count(*)::int AS n FROM contact_note WHERE contact_id = $1`, [ids.sam])).rows[0].n).toBe(0);
  });

  it('CSV export: admins only, filtered, no spam unless shown, formulas escaped, audited', async () => {
    expect((await post('/admin/inquiries/export', {}, 'editor')).status).toBe(403);
    expect((await post('/admin/inquiries/export', {}, 'viewer')).status).toBe(403);

    const res = await post('/admin/inquiries/export', { q: 'Crmtest', pillar: 'basic-needs' }, 'admin');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/csv/);
    expect(res.headers['content-disposition']).toMatch(/attachment; filename="srca-inquiries-\d{4}-\d{2}-\d{2}\.csv"/);
    const lines = res.text.replace(/^﻿/, '').trim().split('\r\n');
    expect(lines[0]).toContain('"Inquiry ID"');
    expect(lines).toHaveLength(3); // header + Maya's two
    expect(lines.slice(1).map((l) => Number(l.split(',')[0].replaceAll('"', '')))).toEqual([ids.mayaNew, ids.mayaOld]);
    const audit = await lastAudit('crm_export');
    expect(audit.user_id).toBe(ids.admin);
    expect(audit.details).toMatchObject({ filters: { q: 'Crmtest', pillar: 'basic-needs' }, rows: 2 });

    const plain = await post('/admin/inquiries/export', { q: 'Crmtest' }, 'admin');
    expect(plain.text).not.toContain('spam.crm@example.org');
    const withSpam = await post('/admin/inquiries/export', { q: 'Crmtest', spam: '1' }, 'admin');
    expect(withSpam.text).toContain('spam.crm@example.org');
    expect((await lastAudit('crm_export')).details).toMatchObject({ filters: { spam: '1' } });

    // A name typed into the public form as a formula comes out as text.
    await query(`UPDATE contact SET first_name = '=HYPERLINK("http://x")' WHERE contact_id = $1`, [ids.sam]);
    const evil = await post('/admin/inquiries/export', { q: 'sam.crm' }, 'admin');
    expect(evil.text).toContain(`"'=HYPERLINK(""http://x"") Crmtest"`);
    await query(`UPDATE contact SET first_name = 'Sam' WHERE contact_id = $1`, [ids.sam]);
  });

  it('requires staff approval, then creates and links one internal project', async () => {
    const path = `/admin/inquiries/${ids.samInq}/work`;
    const form = { name: 'Library reading room', pillar: 'education', summary: 'Books and a reading space.' };
    expect((await post(`${path}/project`, form)).status).toBe(409);
    expect((await post(`${path}/approve`, {}, 'viewer')).status).toBe(403);
    expect((await post(`${path}/approve`, { _csrf: '' })).status).toBe(403);
    expect((await post(`/admin/inquiries/${ids.spamInq}/work/approve`)).status).toBe(409);
    expect((await post(`${path}/approve`)).status).toBe(303);
    expect((await lastAudit('crm_work_approve')).record_id).toBe(String(ids.samInq));
    expect((await get(`${path}/project`)).text).toContain('Create project');
    expect((await get(`${path}/project`, 'viewer')).status).toBe(403);
    expect((await post(`${path}/project`, { ...form, pillar: 'invalid' })).status).toBe(422);

    const responses = await Promise.all([
      post(`${path}/project`, form), post(`${path}/project`, form),
    ]);
    expect(responses.map((result) => result.status)).toEqual([303, 303]);
    const { rows } = await query(`SELECT p.project_id, p.status, p.is_public, p.summary, w.inquiry_id
      FROM project p LEFT JOIN inquiry_work w USING (project_id) WHERE p.name = $1`, [form.name]);
    expect(rows).toEqual([expect.objectContaining({
      status: 'active', is_public: false, summary: form.summary, inquiry_id: ids.samInq,
    })]);
    expect((await get(`/admin/inquiries/${ids.samInq}`)).text).toContain(`/admin/projects#project-${rows[0].project_id}`);
    expect((await get('/admin/projects')).text).toContain(form.name);
    expect((await lastAudit('crm_work_create')).details).toEqual({ inquiry_id: ids.samInq });
  });

  it('keeps the directory and existing inquiry available before the migration', async () => {
    await query('ALTER TABLE inquiry_work RENAME TO inquiry_work_before_migration');
    try {
      const page = await get(`/admin/inquiries/${ids.samInq}`);
      expect(page.status).toBe(200);
      expect(page.text).not.toContain('Approve for a project or business');
      expect((await get('/admin/projects')).text).toContain('Test Bakery');
      expect((await post(`/admin/inquiries/${ids.samInq}/work/approve`)).status).toBe(503);
    } finally {
      await query('ALTER TABLE inquiry_work_before_migration RENAME TO inquiry_work');
    }
  });

  it('creates a business under an active project from a separate approved inquiry', async () => {
    const path = `/admin/inquiries/${ids.mayaOld}/work`;
    const { rows: [parent] } = await query(`SELECT project_id, pillar_id FROM project WHERE slug = 'test-market-vendors'`);
    expect((await post(`${path}/approve`)).status).toBe(303);
    expect((await post(`${path}/business`, { name: 'Water delivery', project_id: '2147483647' })).status).toBe(422);
    expect((await post(`${path}/business`, { name: 'Water delivery', project_id: parent.project_id })).status).toBe(303);
    const { rows: [business] } = await query(`SELECT b.* FROM business b JOIN inquiry_work w USING (business_id) WHERE w.inquiry_id = $1`, [ids.mayaOld]);
    expect(business).toMatchObject({ project_id: parent.project_id, pillar_id: parent.pillar_id, status: 'startup', is_public: false });
    expect((await get('/admin/projects')).text).toContain(business.name);
  });
});
