// /admin/places: add, edit and archive projects and businesses
// (routes/admin-places.js, lib/places.js), and what a phone sees at its next
// sync (/field/api/bootstrap + public/field/js/place-filter.js).
//
// Checks: who may read and write (viewer reads; editor and admin write;
// field agents get nothing), CSRF and same-origin, zod validation (Solomon
// Islands bounds, target >= 0), unique slugs from the name, one audit row
// per create / edit / archive, a business's first "what it does" text going
// through lib/versions.js, no second edit path for that text, and a new
// project reaching the phone while an archived one leaves its pick list.
import crypto from 'crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb } from './helpers/db.js';
import app from '../app.js';
import poolModule from '../db/pool.js';
import staffSession from './helpers/staff-session.js';
import places from '../lib/places.js';
import { pickablePlaces } from '../public/field/js/place-filter.js';

const { pool, query } = poolModule;
const { createStaffSession } = staffSession;
const SECRET = process.env.SESSION_SECRET;
const PASSWORD = process.env.FIELD_STUB_PASSWORD;
const HOST = 'places.test';
const ORIGIN = `http://${HOST}`;
const TAG = crypto.randomUUID().slice(0, 8);   // this run's names, so cleanup only touches ours

// ---------------------------------------------------------------------------
// Pure
// ---------------------------------------------------------------------------
describe('lib/places.js validation (zod)', () => {
  const project = { name: ' Auki Water ', pillar_id: '1', status: 'active', latitude: '-8.77', longitude: '160.70', is_public: 'on' };

  it('accepts a good project, trims, and turns the form strings into values', () => {
    expect(places.validate('project', project)).toEqual({
      values: { name: 'Auki Water', pillar_id: 1, status: 'active', latitude: -8.77, longitude: 160.7, is_public: true },
    });
    expect(places.validate('project', { ...project, latitude: '', longitude: '', is_public: undefined }).values)
      .toMatchObject({ latitude: undefined, longitude: undefined, is_public: false });
  });

  it('refuses coordinates outside Solomon Islands, one coordinate alone, and a bad status', () => {
    expect(places.validate('project', { ...project, latitude: '51.5', longitude: '-0.12' }).errors).toEqual({
      latitude: 'Latitude must be a number between -12.5 and -5 (inside Solomon Islands).',
      longitude: 'Longitude must be a number between 155 and 170.5 (inside Solomon Islands).',
    });
    expect(places.validate('project', { ...project, longitude: '' }).errors)
      .toEqual({ longitude: 'Enter both latitude and longitude, or leave both empty.' });
    expect(places.validate('project', { ...project, latitude: 'north' }).errors.latitude).toMatch(/between/);
    expect(places.validate('project', { ...project, status: 'operating' }).errors).toEqual({ status: 'Choose a status.' });
    expect(places.validate('project', { ...project, name: '   ' }).errors).toEqual({ name: 'Enter a name.' });
    expect(places.validate('project', { ...project, name: '<b>x</b>' }).errors.name).toMatch(/plain text/);
  });

  it('business: needs a project; target must be 0 or more; dates must be real dates', () => {
    const biz = { name: 'Gizo Oil', pillar_id: '3', project_id: '2', status: 'startup', self_sustain_target_sbd: '6000', start_date: '2026-03-01' };
    expect(places.validate('business', biz).values).toMatchObject({ project_id: 2, self_sustain_target_sbd: 6000, start_date: '2026-03-01' });
    expect(places.validate('business', { ...biz, self_sustain_target_sbd: '0' }).values.self_sustain_target_sbd).toBe(0);
    const bad = places.validate('business', { ...biz, project_id: '', self_sustain_target_sbd: '-5', start_date: '2026-02-30', status: 'active' }).errors;
    expect(bad).toEqual({
      project_id: 'Choose the project that started this business.',
      self_sustain_target_sbd: 'Monthly target: enter a number of SBD, 0 or more.',
      start_date: 'Start date: enter a date (YYYY-MM-DD).',
      status: 'Choose a status.',
    });
  });

  it('slugify makes a web address name from the name', () => {
    expect(places.slugify('Auki Water Tanks')).toBe('auki-water-tanks');
    expect(places.slugify('  Tétéré  Market & Co. ')).toBe('tetere-market-co');
    expect(places.slugify('!!!')).toBe('place');
  });

  it('the phone pick list leaves out closed places, except the one an entry already uses', () => {
    const list = [{ project_id: 1, status: 'active' }, { project_id: 2, status: 'closed' }, { project_id: 3, status: 'paused' }];
    expect(pickablePlaces(list, 'project_id').map((p) => p.project_id)).toEqual([1, 3]);
    expect(pickablePlaces(list, 'project_id', 2).map((p) => p.project_id)).toEqual([1, 2, 3]);
  });
});

// ---------------------------------------------------------------------------
// With the database
// ---------------------------------------------------------------------------
describeDb('/admin/places', () => {
  let ids;
  let cookies;
  let csrf;

  const get = (p, who = 'editor') => request(app).get(p).set('Host', HOST).set('Cookie', cookies[who]);
  const post = (p, form = {}, who = 'editor', { token = true, origin = ORIGIN } = {}) => {
    const r = request(app).post(p).set('Host', HOST).set('Cookie', cookies[who]).type('form');
    if (origin) r.set('Origin', origin);
    return r.send(token ? { _csrf: csrf[who], ...form } : form);
  };
  const audits = async (action, table, id) => (await query(
    `SELECT user_id, details FROM audit_log WHERE action = $1 AND table_name = $2 AND record_id = $3 ORDER BY audit_id`,
    [action, table, String(id)])).rows;
  const projectForm = (o = {}) => ({
    name: `Test Places Water ${TAG}`, pillar_id: String(ids.pillar), province_id: String(ids.province), status: 'active',
    latitude: '-9.43', longitude: '159.95', summary: 'Water tanks for two villages.', is_public: 'on', ...o,
  });
  const idFrom = (res) => Number(res.headers.location.split('/').pop());

  beforeAll(async () => {
    await query(`INSERT INTO app_user (email, full_name, role) VALUES
                   ('viewer@example.org', 'Test Viewer', 'viewer'), ('admin@example.org', 'Test Admin', 'admin')
                 ON CONFLICT (email) DO NOTHING`);
    ids = (await query(
      `SELECT (SELECT user_id FROM app_user WHERE email='editor@example.org') AS editor,
              (SELECT user_id FROM app_user WHERE email='viewer@example.org') AS viewer,
              (SELECT user_id FROM app_user WHERE email='admin@example.org') AS admin,
              (SELECT user_id FROM app_user WHERE email='agent@example.org') AS agent,
              (SELECT pillar_id FROM pillar ORDER BY sort_order LIMIT 1) AS pillar,
              (SELECT province_id FROM province WHERE name = 'Honiara') AS province`)).rows[0];
    const mk = (id, role) => createStaffSession(pool, { id, role }, SECRET);
    const made = {
      editor: await mk(ids.editor, 'editor'), admin: await mk(ids.admin, 'admin'),
      viewer: await mk(ids.viewer, 'viewer'), field: await mk(ids.agent, 'field'),
    };
    cookies = Object.fromEntries(Object.entries(made).map(([k, v]) => [k, v.cookie]));
    csrf = Object.fromEntries(Object.entries(made).map(([k, v]) => [k, v.csrf]));
  });

  afterAll(async () => {
    const like = `%${TAG}%`;
    await query(`DELETE FROM business_version WHERE business_id IN (SELECT business_id FROM business WHERE name LIKE $1)`, [like]);
    await query(`DELETE FROM business WHERE name LIKE $1`, [like]);
    await query(`DELETE FROM project WHERE name LIKE $1`, [like]);
  });

  it('viewer reads the list and a place but gets no forms, and every write is refused; field agents get nothing', async () => {
    const made = await post('/admin/places/new?kind=project', projectForm({ name: `Test Places Read ${TAG}` }));
    const id = idFrom(made);
    const list = await get('/admin/places', 'viewer');
    expect(list.status).toBe(200);
    expect(list.text).toContain(`Test Places Read ${TAG}`);
    expect(list.text).toMatch(/href="\/admin\/places"[^>]*aria-current="page"/);   // the nav item, current
    expect(list.text).not.toContain('/admin/places/new');
    const page = await get(`/admin/places/project/${id}`, 'viewer');
    expect(page.status).toBe(200);
    expect(page.text).not.toContain('<form method="post" action="/admin/places/');
    expect((await get('/admin/places/new?kind=project', 'viewer')).status).toBe(403);
    expect((await post('/admin/places/new?kind=project', projectForm({ name: `Test Places Viewer ${TAG}` }), 'viewer')).status).toBe(403);
    expect((await post(`/admin/places/project/${id}`, projectForm({ name: 'Renamed' }), 'viewer')).status).toBe(403);
    expect((await post(`/admin/places/project/${id}/archive`, {}, 'viewer')).status).toBe(403);
    expect((await query('SELECT name, status FROM project WHERE project_id = $1', [id])).rows[0])
      .toEqual({ name: `Test Places Read ${TAG}`, status: 'active' });
    expect((await query('SELECT 1 FROM project WHERE name = $1', [`Test Places Viewer ${TAG}`])).rowCount).toBe(0);
    for (const res of [await get('/admin/places', 'field'), await post(`/admin/places/project/${id}/archive`, {}, 'field')]) {
      expect([302, 303, 403]).toContain(res.status);
    }
    expect((await query('SELECT status FROM project WHERE project_id = $1', [id])).rows[0].status).toBe('active');
  });

  it('editor creates a project: unique slug from the name, audited; CSRF and same-origin are enforced', async () => {
    const form = projectForm({ name: `Test Places Market ${TAG}` });
    expect((await post('/admin/places/new?kind=project', form, 'editor', { token: false })).status).toBe(403);
    expect((await post('/admin/places/new?kind=project', form, 'editor', { origin: 'https://evil.example' })).status).toBe(403);
    expect((await query('SELECT 1 FROM project WHERE name = $1', [form.name])).rowCount).toBe(0);

    const first = await post('/admin/places/new?kind=project', form);
    expect(first.status).toBe(303);
    const second = await post('/admin/places/new?kind=project', form, 'admin');
    const [a, b] = [idFrom(first), idFrom(second)];
    const rows = (await query('SELECT project_id, slug, status, is_public, latitude::float AS lat FROM project WHERE project_id = ANY($1) ORDER BY project_id', [[a, b]])).rows;
    const base = `test-places-market-${TAG}`;
    expect(rows).toEqual([
      { project_id: a, slug: base, status: 'active', is_public: true, lat: -9.43 },
      { project_id: b, slug: `${base}-2`, status: 'active', is_public: true, lat: -9.43 },
    ]);
    expect(await audits('project_create', 'project', a)).toMatchObject([{ user_id: ids.editor, details: { slug: base, name: form.name, status: 'active' } }]);
    expect(await audits('project_create', 'project', b)).toMatchObject([{ user_id: ids.admin }]);
    expect((await get(`/admin/places/project/${a}`)).text).toContain('Phones get it at their next sync.');
  });

  it('validation errors come back on the form (400), with the fields marked, and nothing is saved', async () => {
    const form = projectForm({ name: `Test Places Bad ${TAG}`, latitude: '40', longitude: '159.95' });
    const res = await post('/admin/places/new?kind=project', form);
    expect(res.status).toBe(400);
    expect(res.text).toContain('Latitude must be a number between -12.5 and -5 (inside Solomon Islands).');
    expect(res.text).toMatch(/id="latitude"[^>]*aria-invalid="true"/);
    expect(res.text).toContain(`value="Test Places Bad ${TAG}"`);
    expect((await query('SELECT 1 FROM project WHERE name = $1', [form.name])).rowCount).toBe(0);
    // A crafted pillar or province that doesn't exist.
    const crafted = await post('/admin/places/new?kind=project', projectForm({ name: `Test Places Bad ${TAG}`, pillar_id: '32000', province_id: '32000' }));
    expect(crafted.status).toBe(400);
    expect(crafted.text).toContain('Choose a pillar.');
    expect(crafted.text).toContain('Choose a province from the list.');
    expect((await post('/admin/places/new?kind=planet', projectForm())).status).toBe(404);
  });

  it('a business: created with its parent project; its first "what it does" text is version 1 in Site content; later edits there only', async () => {
    const parent = idFrom(await post('/admin/places/new?kind=project', projectForm({ name: `Test Places Parent ${TAG}` })));
    const form = {
      name: `Test Places Bakery ${TAG}`, project_id: String(parent), pillar_id: String(ids.pillar), status: 'startup',
      what_it_does: 'Bakes bread for market stalls.', start_date: '2026-03-01', self_sustain_target_sbd: '6000', target_date: '2027-03-01',
      latitude: '', longitude: '', is_public: 'on',
    };
    expect((await post('/admin/places/new?kind=business', { ...form, self_sustain_target_sbd: '-1' })).status).toBe(400);
    const made = await post('/admin/places/new?kind=business', form);
    expect(made.status).toBe(303);
    const id = idFrom(made);
    const row = (await query(`SELECT project_id, what_it_does, self_sustain_target_sbd::float AS target, to_char(start_date, 'YYYY-MM-DD') AS start,
                                     status, latitude FROM business WHERE business_id = $1`, [id])).rows[0];
    expect(row).toEqual({ project_id: parent, what_it_does: 'Bakes bread for market stalls.', target: 6000, start: '2026-03-01', status: 'startup', latitude: null });
    const history = (await query('SELECT what_it_does, status, created_by FROM business_version WHERE business_id = $1', [id])).rows;
    expect(history).toEqual([{ what_it_does: 'Bakes bread for market stalls.', status: 'published', created_by: ids.editor }]);
    expect(await audits('business_create', 'business', id)).toHaveLength(1);

    // The edit page links to Site content and has no field for the text;
    // posting one anyway changes nothing.
    const page = await get(`/admin/places/business/${id}`);
    expect(page.text).toContain(`href="/admin/content/businesses/${id}"`);
    expect(page.text).not.toContain('name="what_it_does"');
    const edit = await post(`/admin/places/business/${id}`, { ...form, what_it_does: 'Sneaky new text', status: 'operating' });
    expect(edit.status).toBe(303);
    expect((await query('SELECT what_it_does, status FROM business WHERE business_id = $1', [id])).rows[0])
      .toEqual({ what_it_does: 'Bakes bread for market stalls.', status: 'operating' });
    expect((await query('SELECT count(*)::int AS n FROM business_version WHERE business_id = $1', [id])).rows[0].n).toBe(1);
    // An older status this kind doesn't use is not silently replaced.
    await query(`UPDATE business SET status = 'active' WHERE business_id = $1`, [id]);
    expect((await get(`/admin/places/business/${id}`)).text).toContain('<option value="" selected>Choose a status…</option>');
    await query(`UPDATE business SET status = 'operating' WHERE business_id = $1`, [id]);
    expect(await audits('business_edit', 'business', id)).toMatchObject([{ user_id: ids.editor, details: { changes: { status: ['startup', 'operating'] } } }]);
  });

  it('edit writes one audit row with before/after; saving with no change writes none; the slug stays on rename', async () => {
    const id = idFrom(await post('/admin/places/new?kind=project', projectForm({ name: `Test Places Edit ${TAG}` })));
    const { slug } = (await query('SELECT slug FROM project WHERE project_id = $1', [id])).rows[0];
    const res = await post(`/admin/places/project/${id}`, projectForm({ name: `Test Places Edited ${TAG}`, status: 'paused', is_public: undefined }), 'admin');
    expect(res.status).toBe(303);
    expect((await query('SELECT name, slug, status, is_public FROM project WHERE project_id = $1', [id])).rows[0])
      .toEqual({ name: `Test Places Edited ${TAG}`, slug, status: 'paused', is_public: false });
    expect(await audits('project_edit', 'project', id)).toEqual([{
      user_id: ids.admin,
      details: { changes: { name: [`Test Places Edit ${TAG}`, `Test Places Edited ${TAG}`], status: ['active', 'paused'], is_public: [true, false] } },
    }]);
    await post(`/admin/places/project/${id}`, projectForm({ name: `Test Places Edited ${TAG}`, status: 'paused', is_public: undefined }));
    expect(await audits('project_edit', 'project', id)).toHaveLength(1);
    expect((await post(`/admin/places/project/${id}`, projectForm({ longitude: '200' }))).status).toBe(400);
    expect((await post('/admin/places/project/2147483647', projectForm())).status).toBe(404);
  });

  it('archive: status closed, audited once, never deleted; old entries keep pointing at it', async () => {
    const id = idFrom(await post('/admin/places/new?kind=project', projectForm({ name: `Test Places Archive ${TAG}` })));
    expect((await get(`/admin/places/project/${id}`)).text).toContain(`action="/admin/places/project/${id}/archive"`);
    expect((await post(`/admin/places/project/${id}/archive`, {}, 'editor', { token: false })).status).toBe(403);
    expect((await post(`/admin/places/project/${id}/archive`)).status).toBe(303);
    expect((await query('SELECT status FROM project WHERE project_id = $1', [id])).rows[0].status).toBe('closed');
    await post(`/admin/places/project/${id}/archive`);
    expect(await audits('project_archive', 'project', id)).toMatchObject([{ user_id: ids.editor, details: { status: ['active', 'closed'] } }]);
    const page = await get(`/admin/places/project/${id}`);
    expect(page.text).toContain('Closed (archived)');
    expect(page.text).not.toContain('/archive"');
    // Closed projects aren't offered as a new business's parent.
    expect((await get('/admin/places/new?kind=business')).text).not.toContain(`Test Places Archive ${TAG}`);
  });

  it('sync: a new active project reaches the phone at its next bootstrap; an archived one comes down as closed and leaves the pick list', async () => {
    const login = await request(app).post('/field/api/login')
      .send({ email: 'agent@example.org', password: PASSWORD, code: '000000', device_id: crypto.randomUUID() });
    expect(login.status).toBe(200);
    const bootstrap = (since) => request(app).get(`/field/api/bootstrap${since ? `?since=${encodeURIComponent(since)}` : ''}`)
      .set('Authorization', `Bearer ${login.body.token}`);
    const t0 = (await bootstrap()).body.server_time;

    const name = `Test Places Synced ${TAG}`;
    const id = idFrom(await post('/admin/places/new?kind=project', projectForm({ name })));
    const after = await bootstrap(t0);
    expect(after.status).toBe(200);
    const sent = after.body.projects.find((p) => p.project_id === id);
    expect(sent).toMatchObject({ name, status: 'active', latitude: -9.43, longitude: 159.95 });
    expect(pickablePlaces(after.body.projects, 'project_id').map((p) => p.project_id)).toContain(id);

    const t1 = after.body.server_time;
    await post(`/admin/places/project/${id}/archive`);
    const later = await bootstrap(t1);
    const closed = later.body.projects.find((p) => p.project_id === id);
    expect(closed).toMatchObject({ name, status: 'closed' });   // still sent: the phone keeps it for old entries
    expect(pickablePlaces(later.body.projects, 'project_id').map((p) => p.project_id)).not.toContain(id);
    expect(pickablePlaces(later.body.projects, 'project_id', id).map((p) => p.project_id)).toContain(id);
  });
});
