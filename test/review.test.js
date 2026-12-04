// /admin/review (plan §5, Phase 3): access rules, Approve / Reject / Edit,
// the ai_job contract with Heidi's runner, the public views, and what the
// phone sees afterwards through bootstrap.
//
// Entries are created through the real sync API (the phone's own payload
// builder), so these tests run the same rows a phone would produce.
import crypto from 'crypto';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb } from './helpers/db.js';
import app from '../app.js';
import poolModule from '../db/pool.js';
import { toWireEntryWithHash } from '../public/field/js/payload.js';
import staffSession from './helpers/staff-session.js';

const { pool, query } = poolModule;
const { createStaffSession } = staffSession;
const PASSWORD = process.env.FIELD_STUB_PASSWORD;
const SECRET = process.env.SESSION_SECRET;
const HOST = 'review.test';
const ORIGIN = `http://${HOST}`;
const uuid = () => crypto.randomUUID();

describeDb('/admin/review', () => {
  let ids, agentToken, cookies, csrf;
  // Projects this file adds. Removed again in afterAll: other test files
  // share the database and count projects and businesses.
  const createdProjects = [];
  const deviceId = uuid();

  // ---- phone side ---------------------------------------------------------
  const sync = (body) => request(app).post('/field/api/sync').set('Authorization', `Bearer ${agentToken}`)
    .send({ device_id: deviceId, ...body });
  const bootstrap = (since) => request(app).get(`/field/api/bootstrap${since ? `?since=${encodeURIComponent(since)}` : ''}`)
    .set('Authorization', `Bearer ${agentToken}`);

  const makeEntry = async (overrides = {}, photos = []) => toWireEntryWithHash({
    entry_id: uuid(), entry_type: 'visit', project_id: ids.school, business_id: null, entry_date: '2026-11-20',
    people_served: 12, latitude: -9.4319, longitude: 159.9556, gps_accuracy_m: 10, location_source: 'gps',
    note: 'Reading circle', recorded_at: '2026-11-20T01:00:00.000Z', metrics: null, story: null,
    photo_ids: photos.map((p) => p.photo_id), base_version: 0,
    ...(overrides.business_id && !('project_id' in overrides) ? { project_id: null } : {}),
    ...overrides,
  }, photos);
  const makePhoto = (o = {}) => ({
    photo_id: uuid(), width_px: 1600, height_px: 1200, file_bytes: 300000,
    sha256: crypto.randomBytes(32).toString('hex'), has_people: false, alt_text: 'Children reading', consent_ids: [], ...o,
  });
  const metrics = (o = {}) => ({ reporting_month: '2026-10-01', employee_count: 4, hours_worked: 100, revenue_sbd: 1000,
    cogs_sbd: 400, wages_sbd: 300, other_costs_sbd: 50, roadblocks: 'Flour price went up', ...o });

  // Sync one entry and return its wire copy.
  const newEntry = async (overrides, photos) => {
    const e = await makeEntry(overrides, photos);
    const res = await sync({ entries: [e] });
    expect(res.body.results[0].status).toBe('accepted');
    return e;
  };

  // ---- reviewer side ------------------------------------------------------
  const get = (path, who = 'editor') => request(app).get(path).set('Host', HOST).set('Cookie', cookies[who]);
  const post = (path, form = {}, who = 'editor') => request(app).post(path).set('Host', HOST).set('Origin', ORIGIN)
    .set('Cookie', cookies[who]).type('form').send({ _csrf: csrf[who], ...form });
  const approve = (id, form, who) => post(`/admin/review/${id}/approve`, form, who);
  const entryRow = async (id) => (await query(`SELECT * FROM field_entry WHERE entry_id = $1`, [id])).rows[0];
  const jobs = async (id) => (await query(
    `SELECT job_type, status, requested_by FROM ai_job WHERE entry_id = $1 ORDER BY job_type`, [id])).rows;

  const newProject = async (slug) => (await query(
    `INSERT INTO project (pillar_id, name, slug, latitude, longitude, status)
     VALUES ((SELECT pillar_id FROM pillar WHERE slug = 'job-creation'), $1, $1, -9.43, 159.95, 'active')
     RETURNING project_id`, [slug]).then((r) => { createdProjects.push(r.rows[0].project_id); return r; })).rows[0].project_id;
  const addSupporter = async (projectId, receivesUpdates) => {
    const { rows: [c] } = await query(
      `INSERT INTO contact (email, first_name) VALUES ($1, 'Supporter') RETURNING contact_id`, [`${uuid()}@example.org`]);
    await query(`INSERT INTO project_supporter (project_id, contact_id, relationship, receives_updates) VALUES ($1, $2, 'donor', $3)`,
      [projectId, c.contact_id, receivesUpdates]);
  };

  beforeAll(async () => {
    const login = await request(app).post('/field/api/login')
      .send({ email: 'agent@example.org', password: PASSWORD, code: '000000', device_id: deviceId });
    expect(login.status).toBe(200);
    agentToken = login.body.token;

    await query(`INSERT INTO app_user (email, full_name, role) VALUES
                   ('viewer@example.org', 'Test Viewer', 'viewer'), ('admin@example.org', 'Test Admin', 'admin')
                 ON CONFLICT (email) DO NOTHING`);
    const { rows: [r] } = await query(
      `SELECT (SELECT project_id FROM project WHERE slug='test-school-literacy') AS school,
              (SELECT project_id FROM project WHERE slug='test-market-vendors') AS vendors,
              (SELECT business_id FROM business WHERE slug='test-bakery') AS bakery,
              (SELECT business_id FROM business WHERE slug='test-sewing-group') AS sewing,
              (SELECT user_id FROM app_user WHERE email='agent@example.org') AS agent,
              (SELECT user_id FROM app_user WHERE email='editor@example.org') AS editor,
              (SELECT user_id FROM app_user WHERE email='viewer@example.org') AS viewer,
              (SELECT user_id FROM app_user WHERE email='admin@example.org') AS admin`);
    ids = r;

    // Each staff session carries Heidi's CSRF token (staff-session.js); every
    // POST below sends it as _csrf, as the real forms do.
    const mk = async (id, role, mfaPassed = true) => {
      const s = await createStaffSession(pool, { id, role, mfaPassed }, SECRET);
      return { cookie: s.cookie, csrf: s.csrf };
    };
    const made = {
      editor: await mk(ids.editor, 'editor'),
      admin: await mk(ids.admin, 'admin'),
      viewer: await mk(ids.viewer, 'viewer'),
      field: await mk(ids.agent, 'field'),
      noMfa: await mk(ids.editor, 'editor', false),
      none: { cookie: '', csrf: '' },
    };
    cookies = Object.fromEntries(Object.entries(made).map(([k, v]) => [k, v.cookie]));
    csrf = Object.fromEntries(Object.entries(made).map(([k, v]) => [k, v.csrf]));
  });
  afterAll(async () => {
    // Everything hanging off the extra projects (and their businesses), then
    // the places themselves. Photos and business_metric go with ON DELETE CASCADE.
    const placeEntries = `SELECT e.entry_id FROM field_entry e LEFT JOIN business b ON b.business_id = e.business_id
                            WHERE COALESCE(e.project_id, b.project_id) = ANY($1)`;
    await query(`DELETE FROM ai_job WHERE entry_id IN (${placeEntries})`, [createdProjects]);
    await query(`DELETE FROM sync_conflict WHERE entry_id IN (${placeEntries}) OR other_entry_id IN (${placeEntries})`, [createdProjects]);
    await query(`DELETE FROM field_entry WHERE entry_id IN (${placeEntries})`, [createdProjects]);
    await query(`DELETE FROM project_supporter WHERE project_id = ANY($1)`, [createdProjects]);
    await query(`DELETE FROM business WHERE project_id = ANY($1)`, [createdProjects]);
    await query(`DELETE FROM project WHERE project_id = ANY($1)`, [createdProjects]);
    await pool.end();
  });

  // =========================================================================
  // Access
  // =========================================================================
  it('signed out or mfaPassed=false -> redirect to login (GET and POST)', async () => {
    const e = await newEntry();
    for (const who of ['none', 'noMfa']) {
      const list = await get('/admin/review', who);
      expect(list.status).toBe(302);
      expect(list.headers.location).toBe('/admin/login?next=%2Fadmin%2Freview');
      const res = await approve(e.entry_id, {}, who);
      expect(res.status).toBe(302);
      expect(res.headers.location).toMatch(/^\/admin\/login\?next=/);
    }
    expect((await entryRow(e.entry_id)).review_status).toBe('pending');
  });

  // Heidi's requireLogin re-reads app_user on every request: a session whose
  // user has no staff role (field) is ended and sent to the login page.
  it('field role -> signed out and sent to login on every page and action', async () => {
    const e = await newEntry();
    for (const res of [
      await get('/admin/review', 'field'),
      await get(`/admin/review/${e.entry_id}`, 'field'),
      await approve(e.entry_id, {}, 'field'),
    ]) {
      expect(res.status).toBe(302);
      expect(res.headers.location).toMatch(/^\/admin\/login\?next=/);
    }
    expect((await entryRow(e.entry_id)).review_status).toBe('pending');
  });

  it('a deactivated staff member is signed out on their next request (Heidi\'s re-check)', async () => {
    const { rows: [u] } = await query(
      `INSERT INTO app_user (email, full_name, role) VALUES ($1, 'Leaving Editor', 'editor') RETURNING user_id`,
      [`leaving-${uuid()}@example.org`]);
    const s = await createStaffSession(pool, { id: u.user_id, role: 'editor' }, SECRET);
    const ok = await request(app).get('/admin/review').set('Host', HOST).set('Cookie', s.cookie);
    expect(ok.status).toBe(200);
    await query(`UPDATE app_user SET is_active = false WHERE user_id = $1`, [u.user_id]);
    const after = await request(app).get('/admin/review').set('Host', HOST).set('Cookie', s.cookie);
    expect(after.status).toBe(302);
    expect(after.headers.location).toMatch(/^\/admin\/login\?next=/);
    await query(`DELETE FROM app_user WHERE user_id = $1`, [u.user_id]);
  });

  // Ash's simpler signed-in header (#75): no email or role, just Log out.
  it('pages show the staff header\'s Log out (with _csrf) and every form carries _csrf', async () => {
    const e = await newEntry();
    const list = await get('/admin/review');
    expect(list.text).not.toContain('class="admin-role"');
    expect(list.text).toContain('<form class="admin-logout-form" method="post" action="/admin/logout">');
    const detail = await get(`/admin/review/${e.entry_id}`);
    const forms = detail.text.match(/<form[^>]*method="post"[\s\S]*?<\/form>/g);   // any attribute order
    expect(forms.length).toBe(4); // log out, approve, reject, edit
    for (const f of forms) expect(f).toContain(`name="_csrf" value="${csrf.editor}"`);
  });

  it('viewer sees everything but has no buttons, and the server refuses their POSTs', async () => {
    const e = await newEntry({ note: 'Viewer can read this' });
    const list = await get('/admin/review', 'viewer');
    expect(list.status).toBe(200);
    expect(list.text).toContain(`/admin/review/${e.entry_id}`);
    const detail = await get(`/admin/review/${e.entry_id}`, 'viewer');
    expect(detail.status).toBe(200);
    expect(detail.text).toContain('Viewer can read this');
    expect(detail.text).toContain('read-only access');
    expect(detail.text).not.toContain('/approve');
    expect(detail.text).not.toContain('/reject');
    expect(detail.text).not.toContain('/edit');

    expect((await approve(e.entry_id, {}, 'viewer')).status).toBe(403);
    expect((await post(`/admin/review/${e.entry_id}/reject`, { review_note: 'no' }, 'viewer')).status).toBe(403);
    expect((await post(`/admin/review/${e.entry_id}/edit`, { version: 1, entry_date: '2026-11-20', note: 'x' }, 'viewer')).status).toBe(403);
    const row = await entryRow(e.entry_id);
    expect(row).toMatchObject({ review_status: 'pending', version: 1, note: 'Viewer can read this' });
  });

  it('a POST from another origin (or with no Origin/Referer) is refused: CSRF', async () => {
    const e = await newEntry();
    const foreign = await request(app).post(`/admin/review/${e.entry_id}/approve`).set('Host', HOST)
      .set('Origin', 'https://evil.example').set('Cookie', cookies.editor).type('form').send({});
    expect(foreign.status).toBe(403);
    const bare = await request(app).post(`/admin/review/${e.entry_id}/approve`).set('Host', HOST)
      .set('Cookie', cookies.editor).type('form').send({});
    expect(bare.status).toBe(403);
    // A same-origin Referer is accepted when Origin is missing.
    const viaReferer = await request(app).post(`/admin/review/${e.entry_id}/approve`).set('Host', HOST)
      .set('Referer', `${ORIGIN}/admin/review/${e.entry_id}`).set('Cookie', cookies.editor).type('form').send({ _csrf: csrf.editor });
    expect(viaReferer.status).toBe(303);
  });

  it('Heidi\'s CSRF token is required too, even from our own origin', async () => {
    const e = await newEntry();
    const send = (form) => request(app).post(`/admin/review/${e.entry_id}/approve`).set('Host', HOST)
      .set('Origin', ORIGIN).set('Cookie', cookies.editor).type('form').send(form);
    for (const form of [{}, { _csrf: '' }, { _csrf: 'not-the-token' }, { _csrf: csrf.viewer }]) {
      const res = await send(form);
      expect(res.status).toBe(403);
      expect(res.text).toContain('This form has expired');
    }
    for (const path of ['reject', 'edit']) {
      const res = await request(app).post(`/admin/review/${e.entry_id}/${path}`).set('Host', HOST).set('Origin', ORIGIN)
        .set('Cookie', cookies.editor).type('form').send({ review_note: 'x', version: 1, entry_date: '2026-11-20', note: 'x' });
      expect(res.status).toBe(403);
    }
    expect((await entryRow(e.entry_id))).toMatchObject({ review_status: 'pending', version: 1 });
    expect((await send({ _csrf: csrf.editor })).status).toBe(303);
  });

  // =========================================================================
  // Approve
  // =========================================================================
  it('approve sets the status, inserts entry_summary once, resolves the stale alert and writes audit_log', async () => {
    const e = await newEntry();
    await query(`INSERT INTO alert (rule_id, entity_type, entity_id, message)
                 SELECT rule_id, 'field_entry', $1, 'Waiting more than 3 days' FROM alert_rule WHERE rule_key = 'review_queue_stale'`,
      [e.entry_id]);

    const res = await approve(e.entry_id, { feature_in_newsletter: 'on' });
    expect(res.status).toBe(303);
    expect(res.headers.location).toBe('/admin/review');

    const row = await entryRow(e.entry_id);
    expect(row).toMatchObject({ review_status: 'approved', reviewed_by: ids.editor, feature_in_newsletter: true, version: 1 });
    expect(row.reviewed_at).not.toBeNull();
    // School project has no supporters -> only the summary job.
    expect(await jobs(e.entry_id)).toEqual([{ job_type: 'entry_summary', status: 'queued', requested_by: ids.editor }]);

    const { rows: alerts } = await query(`SELECT resolved_at, resolved_by FROM alert WHERE entity_id = $1`, [e.entry_id]);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].resolved_by).toBe(ids.editor);
    expect(alerts[0].resolved_at).not.toBeNull();

    const { rows: audit } = await query(
      `SELECT user_id, action, table_name, details FROM audit_log WHERE record_id = $1`, [e.entry_id]);
    expect(audit).toEqual([{ user_id: ids.editor, action: 'approve', table_name: 'field_entry',
      details: { feature_in_newsletter: true, ai_jobs: ['entry_summary'] } }]);

    // A second click later: "Already approved", nothing new.
    const again = await approve(e.entry_id);
    expect(again.status).toBe(409);
    expect(again.text).toContain('Already approved');
    expect(await jobs(e.entry_id)).toHaveLength(1);
    expect((await query(`SELECT 1 FROM audit_log WHERE record_id = $1`, [e.entry_id])).rowCount).toBe(1);
  });

  it('two approve requests fired at the same moment: one wins, ai_job rows exist exactly once', async () => {
    const pid = await newProject('test-race-project');
    await addSupporter(pid, true);
    const e = await newEntry({ project_id: pid });

    const results = await Promise.all([approve(e.entry_id), approve(e.entry_id, {}, 'admin'), approve(e.entry_id)]);
    expect(results.map((r) => r.status).sort()).toEqual([303, 409, 409]);
    expect((await jobs(e.entry_id)).map((j) => j.job_type)).toEqual(['entry_summary', 'supporter_email']);
    const { rows } = await query(`SELECT COUNT(*)::int AS n FROM audit_log WHERE record_id = $1 AND action = 'approve'`, [e.entry_id]);
    expect(rows[0].n).toBe(1);
  });

  it('supporter_email is queued only when the project has supporters who receive updates', async () => {
    const quiet = await newProject('test-quiet-supporters');
    await addSupporter(quiet, false);
    const e1 = await newEntry({ project_id: quiet });
    await approve(e1.entry_id);
    expect((await jobs(e1.entry_id)).map((j) => j.job_type)).toEqual(['entry_summary']);

    const loud = await newProject('test-loud-supporters');
    await addSupporter(loud, false);
    await addSupporter(loud, true);
    const e2 = await newEntry({ project_id: loud });
    await approve(e2.entry_id);
    expect((await jobs(e2.entry_id)).map((j) => j.job_type)).toEqual(['entry_summary', 'supporter_email']);
  });

  it('supporter_email for a BUSINESS entry: the project is found through the business', async () => {
    const pid = await newProject('test-biz-parent');
    await addSupporter(pid, true);
    const { rows: [b] } = await query(
      `INSERT INTO business (project_id, pillar_id, name, slug, latitude, longitude, status)
       VALUES ($1, (SELECT pillar_id FROM pillar WHERE slug = 'job-creation'), 'Test Fish Market', 'test-fish-market', -9.43, 159.95, 'active')
       RETURNING business_id`, [pid]);
    const e = await newEntry({ business_id: b.business_id, entry_type: 'business_metrics', people_served: null, metrics: metrics() });
    expect((await entryRow(e.entry_id)).project_id).toBeNull();
    await approve(e.entry_id);
    expect((await jobs(e.entry_id)).map((j) => j.job_type)).toEqual(['entry_summary', 'supporter_email']);
  });

  it('approve is refused while a conflict is open, on either side of it', async () => {
    // same_entry: this entry is entry_id.
    const a = await newEntry();
    await query(`INSERT INTO sync_conflict (conflict_type, entry_id, server_version, incoming_version, incoming_from)
                 VALUES ('same_entry', $1, '{}', '{}', $2)`, [a.entry_id, ids.agent]);
    // same_business_month: this entry is the OTHER entry.
    const first = await newEntry({ business_id: ids.sewing, entry_type: 'business_metrics', people_served: null,
      metrics: metrics({ reporting_month: '2026-06-01' }) });
    const b = await newEntry({ business_id: ids.sewing, entry_type: 'business_metrics', people_served: null,
      metrics: metrics({ reporting_month: '2026-07-01' }) });
    await query(`INSERT INTO sync_conflict (conflict_type, entry_id, other_entry_id, server_version, incoming_version, incoming_from)
                 VALUES ('same_business_month', $1, $2, '{}', '{}', $3)`, [first.entry_id, b.entry_id, ids.agent]);

    for (const e of [a, b, first]) {
      const page = await get(`/admin/review/${e.entry_id}`);
      // The entry page says why, in plain words, and links to the conflict.
      expect(page.text).toContain('Why this entry is flagged');
      expect(page.text).toContain('Two versions of this entry');
      expect(page.text).toMatch(/href="\/admin\/conflicts\/\d+">Open the conflict<\/a>/);
      expect(page.text).toMatch(/<button class="srca-button" type="submit" disabled aria-describedby="approve-blocked">Approve<\/button>/);
      const res = await approve(e.entry_id);
      expect(res.status).toBe(409);
      expect(res.text).toContain('open sync conflict');
      expect((await entryRow(e.entry_id)).review_status).toBe('pending');
      expect(await jobs(e.entry_id)).toEqual([]);
    }
  });

  // =========================================================================
  // Reject
  // =========================================================================
  it('reject needs a note: missing, blank or too long -> 400 and nothing changes', async () => {
    const e = await newEntry();
    for (const form of [{}, { review_note: '' }, { review_note: '   ' }, { review_note: 'x'.repeat(301) }]) {
      const res = await post(`/admin/review/${e.entry_id}/reject`, form);
      expect(res.status).toBe(400);
      expect(res.text).toContain('aria-invalid="true"');
    }
    expect((await entryRow(e.entry_id)).review_status).toBe('pending');

    const ok = await post(`/admin/review/${e.entry_id}/reject`, { review_note: '  Please add the number of children.  ' });
    expect(ok.status).toBe(303);
    expect(await entryRow(e.entry_id)).toMatchObject({
      review_status: 'rejected', review_note: 'Please add the number of children.', reviewed_by: ids.editor,
    });
    expect(await jobs(e.entry_id)).toEqual([]);
    const { rows: audit } = await query(`SELECT action, details FROM audit_log WHERE record_id = $1`, [e.entry_id]);
    expect(audit).toEqual([{ action: 'reject', details: { review_note: 'Please add the number of children.' } }]);
    // And a rejected entry can't then be approved from a stale tab.
    expect((await approve(e.entry_id)).status).toBe(409);
  });

  // =========================================================================
  // Edit
  // =========================================================================
  it('an edit with a stale version is refused and changes nothing', async () => {
    const e = await newEntry({ note: 'Original' });
    // Someone else saves first (version 1 -> 2).
    expect((await post(`/admin/review/${e.entry_id}/edit`, { version: 1, entry_date: '2026-11-20', people_served: 12, note: 'First edit' }, 'admin')).status).toBe(303);
    const stale = await post(`/admin/review/${e.entry_id}/edit`, { version: 1, entry_date: '2026-11-20', people_served: 99, note: 'Second edit' });
    expect(stale.status).toBe(409);
    expect(stale.text).toContain('This entry changed since you opened it');
    // The page reloaded with the CURRENT copy.
    expect(stale.text).toContain('First edit');
    expect(stale.text).toContain('name="version" value="2"');
    expect(await entryRow(e.entry_id)).toMatchObject({ note: 'First edit', people_served: 12, version: 2 });
  });

  it('a good edit bumps the version, sets updated_by and writes old/new values to audit_log', async () => {
    const e = await newEntry({ business_id: ids.bakery, entry_type: 'business_metrics', people_served: null,
      note: 'Good month', metrics: metrics({ reporting_month: '2026-05-01', revenue_sbd: 5200 }) });
    const res = await post(`/admin/review/${e.entry_id}/edit`, {
      version: 1, entry_date: '2026-11-20', people_served: '', note: 'Good month (typo fixed)',
      employee_count: 4, hours_worked: 100, revenue_sbd: 520, cogs_sbd: 400, wages_sbd: 300, other_costs_sbd: 50,
    });
    expect(res.status).toBe(303);
    expect(res.headers.location).toBe(`/admin/review/${e.entry_id}`);
    const row = await entryRow(e.entry_id);
    expect(row).toMatchObject({ version: 2, updated_by: ids.editor, note: 'Good month (typo fixed)', review_status: 'pending' });
    const { rows: [m] } = await query(`SELECT revenue_sbd::float AS r FROM business_metric WHERE entry_id = $1`, [e.entry_id]);
    expect(m.r).toBe(520);
    const { rows: [a] } = await query(`SELECT user_id, action, details FROM audit_log WHERE record_id = $1`, [e.entry_id]);
    expect(a).toEqual({ user_id: ids.editor, action: 'edit', details: {
      from_version: 1, to_version: 2,
      old: { note: 'Good month', revenue_sbd: 5200 }, new: { note: 'Good month (typo fixed)', revenue_sbd: 520 },
    } });
  });

  it('a bad edit value -> 400 with the field marked, nothing saved', async () => {
    const e = await newEntry();
    const res = await post(`/admin/review/${e.entry_id}/edit`, { version: 1, entry_date: '2026-11-20', people_served: '-3', note: 'x' });
    expect(res.status).toBe(400);
    expect(res.text).toMatch(/id="edit-people_served"[^>]*aria-invalid="true"/s);
    expect((await entryRow(e.entry_id)).version).toBe(1);
  });

  // =========================================================================
  // Public views: only approved entries count
  // =========================================================================
  it('a pending entry is not in v_public_results / v_map_points; after approve it is', async () => {
    const pid = await newProject('test-views-project');
    const peopleServed = async () => Number((await query(
      `SELECT value FROM v_public_results WHERE metric = 'people_served'`)).rows[0].value);
    const mapPoint = async () => (await query(
      `SELECT approved_entries::int AS n FROM v_map_points WHERE kind = 'project' AND id = $1`, [pid])).rows[0];

    const before = await peopleServed();
    const e = await newEntry({ project_id: pid, entry_type: 'people_served', people_served: 37 });
    expect(await peopleServed()).toBe(before);
    expect(await mapPoint()).toBeUndefined();

    expect((await approve(e.entry_id)).status).toBe(303);
    expect(await peopleServed()).toBe(before + 37);
    expect(await mapPoint()).toEqual({ n: 1 });
  });

  // =========================================================================
  // The phone sees the decision
  // =========================================================================
  it('after approve / reject, bootstrap?since= returns the new status, note and version to the phone', async () => {
    const ok = await newEntry({ note: 'Will be approved' });
    const bad = await newEntry({ note: 'Will be rejected' });
    const { body: first } = await bootstrap();
    const since = first.server_time;

    await approve(ok.entry_id);
    await post(`/admin/review/${bad.entry_id}/reject`, { review_note: 'Photo is blurry' });

    const { body } = await bootstrap(since);
    const byId = Object.fromEntries(body.entries.map((r) => [r.entry_id, r]));
    expect(byId[ok.entry_id]).toMatchObject({ review_status: 'approved', review_note: null, version: 1, has_open_conflict: false });
    expect(byId[bad.entry_id]).toMatchObject({ review_status: 'rejected', review_note: 'Photo is blurry', version: 1 });

    // Fix and resubmit (existing sync rule): same version -> updated, back to pending.
    const fixed = await makeEntry({ entry_id: bad.entry_id, note: 'New photo, sharper', base_version: 1 });
    const res = await sync({ entries: [fixed] });
    expect(res.body.results[0]).toMatchObject({ status: 'updated', version: 2, review_status: 'pending' });
    expect(await entryRow(bad.entry_id)).toMatchObject({ review_status: 'pending', review_note: null, reviewed_by: null });
  });

  it('a reviewer edit bumps the version, so a phone edit from the old version becomes a same_entry conflict', async () => {
    const e = await newEntry({ note: 'Phone original' });
    const { body: first } = await bootstrap();

    expect((await post(`/admin/review/${e.entry_id}/edit`, { version: 1, entry_date: '2026-11-20', people_served: 12, note: 'Reviewer fix' })).status).toBe(303);

    // The phone hears about the new version...
    const { body } = await bootstrap(first.server_time);
    expect(body.entries.find((r) => r.entry_id === e.entry_id)).toMatchObject({ version: 2, review_status: 'pending' });

    // ...but this phone had already edited from version 1 while offline.
    const phoneEdit = await makeEntry({ entry_id: e.entry_id, note: 'Phone edit offline', base_version: 1 });
    const res = await sync({ entries: [phoneEdit] });
    expect(res.body.results[0]).toMatchObject({ status: 'conflict', conflict: true });
    expect(await entryRow(e.entry_id)).toMatchObject({ note: 'Reviewer fix', version: 2 });
    const { rows: [c] } = await query(`SELECT conflict_type, server_version, incoming_version FROM sync_conflict WHERE entry_id = $1`, [e.entry_id]);
    expect(c.conflict_type).toBe('same_entry');
    expect(c.server_version.note).toBe('Reviewer fix');
    expect(c.incoming_version.note).toBe('Phone edit offline');
    // And now approve is blocked until Phase 4 resolves it.
    expect((await approve(e.entry_id)).status).toBe(409);
  });

  // =========================================================================
  // List page content
  // =========================================================================
  it('the list shows place, agent, photos uploading, flags and GPS distance', async () => {
    const withPeople = makePhoto({ has_people: true, consent_ids: [] });   // raises photo_missing_consent (red)
    const biz = await newEntry({ business_id: ids.bakery, entry_type: 'visit', people_served: null,
      latitude: -9.50, longitude: 159.955, recorded_at: '2020-01-01T00:00:00.000Z' }, [withPeople, makePhoto()]);
    await query(`UPDATE photo SET upload_status = 'uploaded' WHERE photo_id <> $1 AND entry_id = $2`, [withPeople.photo_id, biz.entry_id]);
    const noGps = await newEntry({ location_source: 'project_default', latitude: null, longitude: null, gps_accuracy_m: null,
      recorded_at: '2020-01-01T00:00:01.000Z' });

    const res = await get('/admin/review');
    expect(res.status).toBe(200);
    expect(res.text).toMatch(/class="srca-button" href="\/admin\/review\?status=pending" aria-current="page">Pending/);
    expect(res.text).toContain('class="srca-button srca-button--secondary" href="/admin/review?status=approved"');
    expect(res.text).toContain('Open a pending entry to approve it or send it back to the field agent.');
    const rowFor = (id) => res.text.split('<tr>').find((r) => r.includes(`/admin/review/${id}`));
    const bizRow = rowFor(biz.entry_id);
    expect(bizRow).toContain('>Review entry<span');
    expect(bizRow).toContain('Test Bakery (Test Market Vendors)');
    expect(bizRow).toContain('<span class="review-list-meta">Visit</span>');
    expect(bizRow).toContain('Test Field Agent');
    expect(bizRow).toMatch(/datetime="2020-01-01T00:00:00\.000Z">\s*<span>1 Jan 2020<\/span>\s*<span class="review-list-meta">11:00\s+am<\/span>/i);
    expect(bizRow).toMatch(/2<br><span class="srca-small">1 still uploading/);
    // One chip per row: red, because photo_missing_consent is serious
    // (entry_gps_far, ~7.7 km from the bakery, is the yellow one).
    expect(bizRow.match(/class="review-chip /g)).toHaveLength(1);
    expect(bizRow).toContain('review-chip--red review-flag');
    expect(bizRow).toContain('<span class="srca-visually-hidden">Flagged: 2 checks, 1 serious</span>');
    expect(bizRow).toMatch(/title="[^"]*Photo shows people but has no consent attached\.[^"]*"/);
    expect(bizRow).toMatch(/title="[^"]*Entry GPS is 7\.\d km from/);
    expect(rowFor(noGps.entry_id)).toContain('<span class="srca-small">None</span>');
    expect(bizRow).toMatch(/7\.\d km/);
    expect(rowFor(noGps.entry_id)).toContain('no GPS');
    // Oldest recorded_at first.
    expect(res.text.indexOf(biz.entry_id)).toBeLessThan(res.text.indexOf(noGps.entry_id));

    const detail = await get(`/admin/review/${biz.entry_id}`);
    // Every alert in plain words, with its marker and what to do.
    expect(detail.text).toContain('Why this entry is flagged');
    expect(detail.text).toContain('<span class="review-chip review-chip--red">Serious</span>');
    expect(detail.text).toContain('<strong>Photo of people without consent</strong>');
    expect(detail.text).toContain('Photo shows people but has no consent attached.');
    expect(detail.text).toContain('<span class="review-chip review-chip--yellow">Check</span>');
    expect(detail.text).toContain('<strong>Location far from the place</strong>');
    expect(detail.text).toMatch(/Entry GPS is 7\.\d km from/);
    expect(detail.text).toContain('check the location, or ask the field agent'.replace('check', 'Check'));
    // No raw rule_key on either page (as text or the old underscore-less form).
    for (const key of ['entry_gps_far', 'revenue_spike', 'duplicate_photo', 'photo_missing_consent', 'unresolved_conflict', 'review_queue_stale']) {
      for (const [name, html] of [['list', res.text], ['entry', detail.text]]) {
        expect(html, `${key} on ${name}`).not.toContain(key);
        expect(html, `${key} on ${name}`).not.toContain(key.replace(/_/g, ' '));
      }
    }
    expect(detail.text).toContain('No consent: will stay hidden from the public site');
    expect(detail.text).toContain('Still uploading from the phone');
  });
});
