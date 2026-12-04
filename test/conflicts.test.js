// /admin/conflicts (plan §3.3, §5, Phase 4): list + detail for both conflict
// types, resolving each way, the audit/alert side effects, access rules,
// Approve before/after, and what the phone sees and may send afterwards.
//
// Conflicts are made the way they happen for real: through the sync API
// (phone payloads from the phone's own builder) and the review edit form.
import crypto from 'crypto';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb } from './helpers/db.js';
import app from '../app.js';
import poolModule from '../db/pool.js';
import { toWireEntryWithHash } from '../public/field/js/payload.js';
import staffSession from './helpers/staff-session.js';
import fs from 'fs';
import path from 'path';
import conflictsLib from '../lib/conflicts.js';
import aiLib from '../lib/ai.js';

const { pool, query } = poolModule;
const { createStaffSession } = staffSession;
const PASSWORD = process.env.FIELD_STUB_PASSWORD;
const SECRET = process.env.SESSION_SECRET;
const HOST = 'conflicts.test';
const ORIGIN = `http://${HOST}`;
const LOSER_NOTE = 'Replaced during conflict resolution.';
const uuid = () => crypto.randomUUID();

describeDb('/admin/conflicts', () => {
  let ids, cookies, csrf, projectId, shopId;
  const agents = {};
  let month = 0;
  // A fresh month per pair, so pairs from different tests never meet.
  const nextMonth = () => { month += 1; return `${2020 + Math.floor((month - 1) / 12)}-${String(((month - 1) % 12) + 1).padStart(2, '0')}-01`; };

  // ---- phone side ---------------------------------------------------------
  const signIn = async (email) => {
    const deviceId = uuid();
    const res = await request(app).post('/field/api/login').send({ email, password: PASSWORD, code: '000000', device_id: deviceId });
    expect(res.status).toBe(200);
    return { token: res.body.token, deviceId };
  };
  const sync = (who, entries) => request(app).post('/field/api/sync').set('Authorization', `Bearer ${agents[who].token}`)
    .send({ device_id: agents[who].deviceId, entries });
  const syncOne = async (who, e) => (await sync(who, [e])).body.results[0];
  const bootstrap = (who, since) => request(app).get(`/field/api/bootstrap${since ? `?since=${encodeURIComponent(since)}` : ''}`)
    .set('Authorization', `Bearer ${agents[who].token}`);

  const makeEntry = (o = {}) => toWireEntryWithHash({
    entry_id: uuid(), entry_type: 'visit', project_id: projectId, business_id: null, entry_date: '2026-11-20',
    people_served: 10, latitude: -9.4319, longitude: 159.9556, gps_accuracy_m: 10, location_source: 'gps',
    note: 'Phone v1', recorded_at: '2026-11-20T01:00:00.000Z', metrics: null, story: null, photo_ids: [], base_version: 0,
    ...(o.business_id && !('project_id' in o) ? { project_id: null } : {}),
    ...o,
  }, []);
  const metrics = (o = {}) => ({ reporting_month: '2025-01-01', employee_count: 4, hours_worked: 100, revenue_sbd: 1000,
    cogs_sbd: 400, wages_sbd: 300, other_costs_sbd: 50, roadblocks: null, ...o });
  const bizEntry = (m, o = {}) => makeEntry({ business_id: shopId, entry_type: 'business_metrics', people_served: null,
    metrics: metrics(m), ...o });

  // ---- staff side ---------------------------------------------------------
  const get = (path, who = 'editor') => request(app).get(path).set('Host', HOST).set('Cookie', cookies[who]);
  const post = (path, form = {}, who = 'editor') => request(app).post(path).set('Host', HOST).set('Origin', ORIGIN)
    .set('Cookie', cookies[who]).type('form').send({ _csrf: csrf[who], ...form });
  const entryRow = async (id) => (await query(
    `SELECT e.*, bm.revenue_sbd::float AS revenue FROM field_entry e LEFT JOIN business_metric bm USING (entry_id) WHERE e.entry_id = $1`,
    [id])).rows[0];
  const conflictRow = async (id) => (await query(`SELECT * FROM sync_conflict WHERE conflict_id = $1`, [id])).rows[0];
  const versions = async (c) => ({
    left_version: (await entryRow(c.other_entry_id || c.entry_id)).version,
    ...(c.other_entry_id ? { right_version: (await entryRow(c.entry_id)).version } : {}),
  });
  const resolve = async (conflictId, form, who = 'editor') => {
    const c = await conflictRow(conflictId);
    return post(`/admin/conflicts/${conflictId}/resolve`, { ...(await versions(c)), ...form }, who);
  };
  const openAlerts = async (conflictId) => (await query(
    `SELECT a.alert_id FROM alert a JOIN alert_rule r USING (rule_id)
      WHERE r.rule_key = 'unresolved_conflict' AND a.entity_type = 'sync_conflict' AND a.entity_id = $1 AND a.resolved_at IS NULL`,
    [String(conflictId)])).rows;

  // A same_entry conflict, the way it really happens: the phone sends v1, a
  // reviewer corrects it (v2), then the phone sends an edit made from v1.
  const sameEntryConflict = async () => {
    const e = await makeEntry();
    expect((await syncOne('a', e)).status).toBe('accepted');
    const edit = await post(`/admin/review/${e.entry_id}/edit`, { version: 1, entry_date: '2026-11-20', people_served: 10, note: 'Reviewer fix' });
    expect(edit.status).toBe(303);
    const stale = await makeEntry({ entry_id: e.entry_id, people_served: 15, note: 'Phone edit', base_version: 1 });
    expect(await syncOne('a', stale)).toMatchObject({ status: 'conflict', conflict: true });
    const { rows: [c] } = await query(`SELECT conflict_id FROM sync_conflict WHERE entry_id = $1 AND resolved_at IS NULL`, [e.entry_id]);
    return { entryId: e.entry_id, stale, conflictId: c.conflict_id };
  };

  // A same_business_month pair: agent A's entry is on the server, agent B's
  // arrives second for the same business and month.
  const pairConflict = async () => {
    const m = nextMonth();
    const a = await bizEntry({ reporting_month: m, revenue_sbd: 1000 }, { note: 'A' });
    expect((await syncOne('a', a)).status).toBe('accepted');
    const b = await bizEntry({ reporting_month: m, revenue_sbd: 1500 }, { note: 'B' });
    expect(await syncOne('b', b)).toMatchObject({ status: 'accepted', conflict: true });
    const { rows: [c] } = await query(`SELECT conflict_id FROM sync_conflict WHERE entry_id = $1`, [b.entry_id]);
    return { a, b, conflictId: c.conflict_id, month: m };
  };

  beforeAll(async () => {
    await query(`INSERT INTO app_user (email, full_name, role) VALUES
                   ('viewer@example.org', 'Test Viewer', 'viewer'), ('agent-b@example.org', 'Test Agent B', 'field')
                 ON CONFLICT (email) DO NOTHING`);
    agents.a = await signIn('agent@example.org');
    agents.b = await signIn('agent-b@example.org');
    const { rows: [r] } = await query(
      `SELECT (SELECT user_id FROM app_user WHERE email='agent@example.org') AS agent,
              (SELECT user_id FROM app_user WHERE email='editor@example.org') AS editor,
              (SELECT user_id FROM app_user WHERE email='viewer@example.org') AS viewer`);
    ids = r;
    // Own project + business, removed in afterAll (other test files count places).
    projectId = (await query(
      `INSERT INTO project (pillar_id, name, slug, latitude, longitude, status)
       VALUES ((SELECT pillar_id FROM pillar WHERE slug = 'job-creation'), 'Test Conflict Village', 'test-conflict-village', -9.4319, 159.9556, 'active')
       RETURNING project_id`)).rows[0].project_id;
    shopId = (await query(
      `INSERT INTO business (project_id, pillar_id, name, slug, latitude, longitude, status)
       VALUES ($1, (SELECT pillar_id FROM pillar WHERE slug = 'job-creation'), 'Test Conflict Shop', 'test-conflict-shop', -9.4319, 159.9556, 'active')
       RETURNING business_id`, [projectId])).rows[0].business_id;

    // Each staff session carries Heidi's CSRF token (staff-session.js); every
    // POST below sends it as _csrf, as the real form does.
    const mk = async (id, role, mfaPassed = true) => {
      const s = await createStaffSession(pool, { id, role, mfaPassed }, SECRET);
      return { cookie: s.cookie, csrf: s.csrf };
    };
    const made = {
      editor: await mk(ids.editor, 'editor'),
      viewer: await mk(ids.viewer, 'viewer'),
      field: await mk(ids.agent, 'field'),
      noMfa: await mk(ids.editor, 'editor', false),
    };
    cookies = Object.fromEntries(Object.entries(made).map(([k, v]) => [k, v.cookie]));
    csrf = Object.fromEntries(Object.entries(made).map(([k, v]) => [k, v.csrf]));
  });

  afterAll(async () => {
    const placeEntries = `SELECT e.entry_id FROM field_entry e LEFT JOIN business b ON b.business_id = e.business_id
                           WHERE COALESCE(e.project_id, b.project_id) = $1`;
    await query(`DELETE FROM ai_job WHERE entry_id IN (${placeEntries})`, [projectId]);
    await query(`DELETE FROM sync_conflict WHERE entry_id IN (${placeEntries}) OR other_entry_id IN (${placeEntries})`, [projectId]);
    await query(`DELETE FROM field_entry WHERE entry_id IN (${placeEntries})`, [projectId]);
    await query(`DELETE FROM business WHERE project_id = $1`, [projectId]);
    await query(`DELETE FROM project WHERE project_id = $1`, [projectId]);
    await pool.end();
  });

  // =========================================================================
  // List and detail
  // =========================================================================
  it('both conflict types show in the list and detail views with the right counts, and each raised one red alert', async () => {
    const before = (await query(`SELECT COUNT(*)::int AS n FROM sync_conflict WHERE resolved_at IS NULL`)).rows[0].n;
    const se = await sameEntryConflict();
    const pair = await pairConflict();

    expect(await openAlerts(se.conflictId)).toHaveLength(1);
    expect(await openAlerts(pair.conflictId)).toHaveLength(1);

    const list = await get('/admin/conflicts');
    expect(list.status).toBe(200);
    expect(list.text).toContain(`<h2 id="h-open">Open conflicts (${before + 2})</h2>`);
    expect(list.text).toContain(`/admin/conflicts/${se.conflictId}`);
    expect(list.text).toContain(`/admin/conflicts/${pair.conflictId}`);
    expect(list.text).toContain('Two versions of the same entry');
    expect(list.text).toContain('Two reports for the same business and month');
    const pairRow = list.text.split('<li>').find((r) => r.includes(`/admin/conflicts/${pair.conflictId}"`));
    expect(pairRow).toContain('Test Conflict Shop (Test Conflict Village)');
    expect(pairRow).toContain('Test Field Agent');
    expect(pairRow).toContain('Test Agent B');
    // Oldest first.
    expect(list.text.indexOf(`/admin/conflicts/${se.conflictId}"`)).toBeLessThan(list.text.indexOf(`/admin/conflicts/${pair.conflictId}"`));

    const d1 = await get(`/admin/conflicts/${se.conflictId}`);
    expect(d1.status).toBe(200);
    expect(d1.text).toContain('2 fields differ: People served (10 vs 15) and Note.');
    expect(d1.text).toContain('Copy A');
    expect(d1.text).toContain('the server copy (A) stays in place');
    expect(d1.text).toContain('A reviewer edited the server copy (A) in the admin pages.');
    expect(d1.text).toContain('B was edited from version 1, so it doesn’t include the changes in version 2 on the server.');
    expect(d1.text).toMatch(/id="pick_note_left" name="pick_note" value="left" checked/);
    expect(d1.text).toMatch(/<label for="pick_note_right">Keep B<\/label>/);
    expect(d1.text).not.toContain('name="pick_entry_date"');     // same on both sides: no radio
    expect(d1.text).toContain('Show 2 matching fields');         // entry date + location
    expect(d1.text).toContain(`href="/admin/review/${se.entryId}"`);
    expect(d1.text).toContain('Suggest a merge');

    const d2 = await get(`/admin/conflicts/${pair.conflictId}`);
    expect(d2.text).toContain(`Two ${new Intl.DateTimeFormat('en-AU', { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(new Date(`${pair.month}T00:00:00Z`))} reports for Test Conflict Shop`);
    expect(d2.text).toContain('Report A');
    expect(d2.text).toContain('both reports stay in the review queue');
    expect(d2.text).toContain('name="keep" value="left" checked');
    expect(d2.text).toContain('Keep this report');
    expect(d2.text).toContain('Revenue (SBD 1,000 vs SBD 1,500)');
    expect(d2.text).not.toContain('name="pick_revenue_sbd"');     // one choice per report, not per field
    expect(d2.text).not.toContain('name="pick_reporting_month"');
    expect(d2.text).toContain('Roadblocks (internal only)');      // matching (both empty): under "Show N matching fields"
    expect(d2.text).toContain(`href="/admin/review/${pair.a.entry_id}"`);
    expect(d2.text).toContain(`href="/admin/review/${pair.b.entry_id}"`);

    // Clean up so later count checks start from zero open here.
    expect((await resolve(se.conflictId, { action: 'all_left' })).status).toBe(303);
    expect((await resolve(pair.conflictId, { action: 'all_left' })).status).toBe(303);
  });

  // =========================================================================
  // Resolve same_entry, each way
  // =========================================================================
  it.each([
    ['all_left', {}, 'kept_server', { note: 'Reviewer fix', people_served: 10 }],
    ['all_right', {}, 'kept_incoming', { note: 'Phone edit', people_served: 15 }],
    ['choices', { pick_note: 'right', pick_people_served: 'left' }, 'merged', { note: 'Phone edit', people_served: 10 }],
  ])('same_entry %s -> %s: version bumps, values match, audit + alert done', async (action, picks, resolution, expected) => {
    const { entryId, stale, conflictId } = await sameEntryConflict();
    const res = await resolve(conflictId, { action, ...picks });
    expect(res.status).toBe(303);
    expect(res.headers.location).toBe('/admin/conflicts');

    const row = await entryRow(entryId);
    expect(row).toMatchObject({ ...expected, version: 3, updated_by: ids.editor, review_status: 'pending' });
    expect(await conflictRow(conflictId)).toMatchObject({ resolution, resolved_by: ids.editor });
    expect((await conflictRow(conflictId)).resolved_at).not.toBeNull();
    expect(await openAlerts(conflictId)).toEqual([]);

    const { rows: audit } = await query(
      `SELECT user_id, action, table_name, details FROM audit_log WHERE table_name = 'sync_conflict' AND record_id = $1`, [String(conflictId)]);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ user_id: ids.editor, action: 'resolve_conflict', table_name: 'sync_conflict' });
    expect(audit[0].details).toMatchObject({ conflict_type: 'same_entry', resolution, kept_entry_id: entryId, rejected_entry_id: null, to_version: 3 });
    // kept_incoming stores the phone's hash: a retry of that payload is a
    // harmless duplicate, not a fresh conflict.
    if (resolution === 'kept_incoming') {
      expect(row.payload_sha256).toBe(stale.payload_sha256);
      expect((await syncOne('a', stale)).status).toBe('duplicate');
    }
  });

  // =========================================================================
  // Resolve same_business_month
  // =========================================================================
  it('same_business_month: keep B -> A is rejected with the exact note, B stays pending with a new version', async () => {
    const { a, b, conflictId } = await pairConflict();
    const res = await resolve(conflictId, { action: 'all_right' });
    expect(res.status).toBe(303);

    expect(await entryRow(a.entry_id)).toMatchObject({ review_status: 'rejected', review_note: LOSER_NOTE, reviewed_by: ids.editor, version: 1 });
    expect(await entryRow(b.entry_id)).toMatchObject({ review_status: 'pending', review_note: null, version: 2, revenue: 1500 });
    expect(await conflictRow(conflictId)).toMatchObject({ resolution: 'kept_incoming' });
    const { rows: [audit] } = await query(`SELECT details FROM audit_log WHERE table_name = 'sync_conflict' AND record_id = $1`, [String(conflictId)]);
    expect(audit.details).toMatchObject({ kept_entry_id: b.entry_id, rejected_entry_id: a.entry_id });
  });

  it('same_business_month merged: keep A but take B\'s revenue', async () => {
    const { a, b, conflictId } = await pairConflict();
    const res = await resolve(conflictId, { action: 'choices', keep: 'left', pick_revenue_sbd: 'right', pick_note: 'left' });
    expect(res.status).toBe(303);
    expect(await entryRow(a.entry_id)).toMatchObject({ review_status: 'pending', version: 2, revenue: 1500, note: 'A' });
    expect(await entryRow(b.entry_id)).toMatchObject({ review_status: 'rejected', review_note: LOSER_NOTE });
    expect(await conflictRow(conflictId)).toMatchObject({ resolution: 'merged' });
  });

  it('resolving twice does nothing the second time', async () => {
    const { entryId, conflictId } = await sameEntryConflict();
    expect((await resolve(conflictId, { action: 'all_right' })).status).toBe(303);
    const after = await entryRow(entryId);
    // Second click: the form still carries the versions it was opened at.
    const again = await post(`/admin/conflicts/${conflictId}/resolve`, { action: 'all_left', left_version: 2 });
    expect(again.status).toBe(409);
    expect(again.text).toContain('Already resolved');
    expect(await entryRow(entryId)).toMatchObject({ version: after.version, note: after.note });
    expect(await conflictRow(conflictId)).toMatchObject({ resolution: 'kept_incoming' });
    const { rows } = await query(`SELECT COUNT(*)::int AS n FROM audit_log WHERE table_name = 'sync_conflict' AND record_id = $1`, [String(conflictId)]);
    expect(rows[0].n).toBe(1);
  });

  it('two resolutions fired at once: exactly one wins', async () => {
    const { entryId, conflictId } = await sameEntryConflict();
    const form = { action: 'all_right', left_version: 2 };
    const results = await Promise.all([1, 2, 3].map(() => post(`/admin/conflicts/${conflictId}/resolve`, form)));
    expect(results.map((r) => r.status).sort()).toEqual([303, 409, 409]);
    expect((await entryRow(entryId)).version).toBe(3);
  });

  it('a stale form (the entry changed after the page was opened) is refused', async () => {
    const { a, b, conflictId } = await pairConflict();
    // Agent B fixes their entry (new month) while the reviewer has the page open.
    const fixed = await bizEntry({ reporting_month: nextMonth(), revenue_sbd: 1500 }, { entry_id: b.entry_id, note: 'B', base_version: 1 });
    expect((await syncOne('b', fixed)).status).toBe('updated');
    const res = await post(`/admin/conflicts/${conflictId}/resolve`, { action: 'all_left', left_version: 1, right_version: 1 });
    expect(res.status).toBe(409);
    expect(res.text).toContain('changed since you opened this page');
    expect((await conflictRow(conflictId)).resolved_at).toBeNull();
    expect((await entryRow(a.entry_id)).review_status).toBe('pending');
  });

  // =========================================================================
  // Access
  // =========================================================================
  it('viewer can read but POST -> 403; field -> 403; mfaPassed false -> login; no Origin -> 403', async () => {
    const { conflictId } = await sameEntryConflict();
    const page = await get(`/admin/conflicts/${conflictId}`, 'viewer');
    expect(page.status).toBe(200);
    expect(page.text).toContain('read-only access');
    expect(page.text).not.toContain('/resolve');

    expect((await resolve(conflictId, { action: 'all_left' }, 'viewer')).status).toBe(403);
    // No staff role: Heidi's requireLogin ends the session and sends them to login.
    const fieldGet = await get('/admin/conflicts', 'field');
    expect(fieldGet.status).toBe(302);
    expect(fieldGet.headers.location).toMatch(/^\/admin\/login\?next=/);
    expect((await resolve(conflictId, { action: 'all_left' }, 'field')).status).toBe(302);
    const noMfa = await resolve(conflictId, { action: 'all_left' }, 'noMfa');
    expect(noMfa.status).toBe(302);
    expect(noMfa.headers.location).toMatch(/^\/admin\/login\?next=/);
    const noOrigin = await request(app).post(`/admin/conflicts/${conflictId}/resolve`).set('Host', HOST)
      .set('Cookie', cookies.editor).type('form').send({ action: 'all_left', left_version: 2 });
    expect(noOrigin.status).toBe(403);
    // Our own origin but no (or a wrong) CSRF token: refused too.
    const c0 = await conflictRow(conflictId);
    for (const token of [undefined, 'not-the-token']) {
      const res = await request(app).post(`/admin/conflicts/${conflictId}/resolve`).set('Host', HOST).set('Origin', ORIGIN)
        .set('Cookie', cookies.editor).type('form').send({ action: 'all_left', ...(await versions(c0)), ...(token ? { _csrf: token } : {}) });
      expect(res.status).toBe(403);
      expect(res.text).toContain('This form has expired');
    }

    expect((await conflictRow(conflictId)).resolved_at).toBeNull();
    await resolve(conflictId, { action: 'all_left' });
  });

  it('staff pages send Referrer-Policy: same-origin, so browsers send a real Origin on their form POSTs', async () => {
    // Under helmet's default no-referrer, Chrome sends `Origin: null` on a
    // form POST and the CSRF check refuses it (found by the Playwright spec).
    for (const path of ['/admin/review', '/admin/conflicts']) {
      expect((await get(path)).headers['referrer-policy']).toBe('same-origin');
    }
    // The public site keeps helmet's stricter default.
    expect((await request(app).get('/')).headers['referrer-policy']).toBe('no-referrer');
  });

  it('an unknown action is refused with 400', async () => {
    const { conflictId } = await sameEntryConflict();
    const res = await resolve(conflictId, { action: 'delete_everything' });
    expect(res.status).toBe(400);
    expect((await conflictRow(conflictId)).resolved_at).toBeNull();
    await resolve(conflictId, { action: 'all_left' });
  });

  // =========================================================================
  // Approve before and after
  // =========================================================================
  it('approve is refused for both entries of an open same_business_month pair; after resolution the winner approves', async () => {
    const { a, b, conflictId } = await pairConflict();
    for (const e of [a, b]) {
      const res = await post(`/admin/review/${e.entry_id}/approve`);
      expect(res.status).toBe(409);
      expect((await entryRow(e.entry_id)).review_status).toBe('pending');
    }
    await resolve(conflictId, { action: 'all_left' });
    expect((await post(`/admin/review/${a.entry_id}/approve`)).status).toBe(303);
    expect((await entryRow(a.entry_id)).review_status).toBe('approved');
    // The loser is rejected, so it can't be approved from a stale tab.
    expect((await post(`/admin/review/${b.entry_id}/approve`)).status).toBe(409);
  });

  it('after resolving a same_entry conflict, approve works and the entry counts in v_public_results', async () => {
    const peopleServed = async () => Number((await query(`SELECT value FROM v_public_results WHERE metric = 'people_served'`)).rows[0].value);
    const { entryId, conflictId } = await sameEntryConflict();
    const before = await peopleServed();
    expect((await post(`/admin/review/${entryId}/approve`)).status).toBe(409);
    await resolve(conflictId, { action: 'all_right' });                 // people_served 15
    expect(await peopleServed()).toBe(before);                          // resolving doesn't approve
    expect((await entryRow(entryId)).review_status).toBe('pending');
    expect((await post(`/admin/review/${entryId}/approve`)).status).toBe(303);
    expect(await peopleServed()).toBe(before + 15);
  });

  // =========================================================================
  // The phone
  // =========================================================================
  it('bootstrap shows the open conflict on BOTH phones of a pair, then the new version and status after resolution', async () => {
    const t0a = (await bootstrap('a')).body.server_time;
    const t0b = (await bootstrap('b')).body.server_time;
    const { a, b, conflictId } = await pairConflict();

    const rowA = (await bootstrap('a', t0a)).body.entries.find((r) => r.entry_id === a.entry_id);
    const rowB = (await bootstrap('b', t0b)).body.entries.find((r) => r.entry_id === b.entry_id);
    expect(rowA).toMatchObject({ has_open_conflict: true, review_status: 'pending' });
    expect(rowB).toMatchObject({ has_open_conflict: true, review_status: 'pending' });

    const t1a = (await bootstrap('a')).body.server_time;
    const t1b = (await bootstrap('b')).body.server_time;
    await resolve(conflictId, { action: 'all_right' });
    const afterA = (await bootstrap('a', t1a)).body.entries.find((r) => r.entry_id === a.entry_id);
    const afterB = (await bootstrap('b', t1b)).body.entries.find((r) => r.entry_id === b.entry_id);
    expect(afterA).toMatchObject({ has_open_conflict: false, review_status: 'rejected', review_note: LOSER_NOTE, version: 1 });
    expect(afterB).toMatchObject({ has_open_conflict: false, review_status: 'pending', version: 2 });
    // The winner comes with the server's copy so the phone can show it.
    expect(afterB.server_copy).toMatchObject({ entry_id: b.entry_id, version: 2, note: 'B' });
    expect(afterB.server_copy.metrics.revenue_sbd).toBe(1500);
  });

  it('a phone still holding the losing copy cannot overwrite the resolution: its next sync is a new conflict', async () => {
    const { entryId, stale, conflictId } = await sameEntryConflict();
    await resolve(conflictId, { action: 'all_left' });                  // the reviewer's copy wins, v3
    // The phone edited its losing copy offline and sends it from base 1.
    const again = await makeEntry({ entry_id: entryId, people_served: 16, note: 'Phone edit, again', base_version: 1 });
    expect(again.payload_sha256).not.toBe(stale.payload_sha256);
    expect(await syncOne('a', again)).toMatchObject({ status: 'conflict', conflict: true });
    expect(await entryRow(entryId)).toMatchObject({ note: 'Reviewer fix', people_served: 10, version: 3 });
    const { rows } = await query(`SELECT conflict_id, resolved_at FROM sync_conflict WHERE entry_id = $1 ORDER BY conflict_id`, [entryId]);
    expect(rows).toHaveLength(2);
    expect(rows[1].resolved_at).toBeNull();
    await resolve(rows[1].conflict_id, { action: 'all_left' });
  });

  it('after resolution, a phone on the new version syncs an edit as updated, not conflict', async () => {
    const { entryId, conflictId } = await sameEntryConflict();
    await resolve(conflictId, { action: 'choices', pick_note: 'right', pick_people_served: 'left' });
    const { version } = await entryRow(entryId);                        // 3, as bootstrap tells the phone
    const edit = await makeEntry({ entry_id: entryId, people_served: 10, note: 'Phone edit, then fixed', base_version: version });
    expect(await syncOne('a', edit)).toMatchObject({ status: 'updated', version: version + 1, review_status: 'pending', conflict: false });
  });

  it('the rejected loser of a pair can be fixed and resubmitted: updated, back to pending', async () => {
    const { a, conflictId } = await pairConflict();
    await resolve(conflictId, { action: 'all_right' });                 // A loses
    // The agent sees "Needs fixing", realises it was last month's numbers.
    const fixed = await bizEntry({ reporting_month: nextMonth(), revenue_sbd: 1000 },
      { entry_id: a.entry_id, note: 'A, correct month', base_version: 1 });
    expect(await syncOne('a', fixed)).toMatchObject({ status: 'updated', version: 2, review_status: 'pending', conflict: false });
    expect(await entryRow(a.entry_id)).toMatchObject({ review_status: 'pending', review_note: null, note: 'A, correct month' });
  });

  // =========================================================================
  // CSP: the S3 image host is allowed on the staff pages only
  // =========================================================================
  it('with S3 on, img-src gets the bucket on /admin/review and /admin/conflicts only', async () => {
    const saved = { d: process.env.STORAGE_DRIVER, b: process.env.S3_BUCKET, r: process.env.AWS_REGION };
    Object.assign(process.env, { STORAGE_DRIVER: 's3', S3_BUCKET: 'demo-bucket', AWS_REGION: 'ap-southeast-2' });
    try {
      const bucket = 'https://demo-bucket.s3.ap-southeast-2.amazonaws.com';
      const imgSrc = (res) => res.headers['content-security-policy'].split(';').map((s) => s.trim()).find((s) => s.startsWith('img-src'));
      for (const path of ['/admin/conflicts', '/admin/review']) {
        const res = await get(path);
        expect(res.status).toBe(200);
        expect(imgSrc(res)).toContain(bucket);
      }
      for (const path of ['/', '/admin/login', '/field/']) {
        const res = await request(app).get(path);
        expect(imgSrc(res)).not.toContain('amazonaws.com');
      }
      // The public site's own img-src (map tiles etc.) is the donor site's
      // business (#31 added tile.openstreetmap.org); what matters here is
      // that the bucket never appears on it.
      expect(imgSrc(await request(app).get('/'))).not.toContain('demo-bucket');
    } finally {
      for (const [k, v] of [['STORAGE_DRIVER', saved.d], ['S3_BUCKET', saved.b], ['AWS_REGION', saved.r]]) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
      }
    }
  });
  // =========================================================================
  // db/seed.sql conflicts 1 and 2: full snapshots, rendered right
  // =========================================================================
  // The two rows' JSON, read from db/seed.sql itself.
  const seedConflicts = () => {
    const sql = fs.readFileSync(path.join(__dirname, '..', 'db', 'seed.sql'), 'utf8');
    const block = sql.slice(sql.indexOf('INSERT INTO sync_conflict'), sql.indexOf(';\n', sql.indexOf('INSERT INTO sync_conflict')));
    const json = [...block.matchAll(/'((?:[^']|'')*)'/g)].map((m) => m[1].replace(/''/g, "'")).filter((t) => t.startsWith('{'));
    expect(json).toHaveLength(4);
    const [s1, i1, s2, i2] = json.map((t) => JSON.parse(t));
    return { c1: { server: s1, incoming: i1 }, c2: { server: s2, incoming: i2 } };
  };
  // A resolved conflict row with the given snapshots, on this test's entries.
  const storedConflict = async ({ type, entryId, otherId = null, server, incoming, resolution = 'kept_incoming' }) => (await query(
    `INSERT INTO sync_conflict (conflict_type, entry_id, other_entry_id, server_version, incoming_version, incoming_from, resolution, resolved_by, resolved_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now()) RETURNING conflict_id`,
    [type, entryId, otherId, server, incoming, ids.agent, resolution, ids.editor])).rows[0].conflict_id;

  it('the seed snapshots have every field the app saves (same keys as real conflicts)', async () => {
    const seed = seedConflicts();
    const se = await sameEntryConflict();
    const real = await conflictRow(se.conflictId);
    expect(Object.keys(seed.c1.server).sort()).toEqual(Object.keys(real.server_version).sort());
    expect(Object.keys(seed.c1.incoming).sort()).toEqual(Object.keys(real.incoming_version).sort());
    const pair = await pairConflict();
    const realPair = await conflictRow(pair.conflictId);
    for (const k of ['server', 'incoming']) {
      expect(Object.keys(seed.c2[k]).sort()).toEqual(Object.keys(realPair.server_version).sort());
      expect(Object.keys(seed.c2[k].metrics).sort()).toEqual(Object.keys(realPair.server_version.metrics).sort());
    }
    await resolve(se.conflictId, { action: 'all_left' });
    await resolve(pair.conflictId, { action: 'all_left' });
  });

  it('seed conflict 1 shows People served 175 vs 180 and Note; conflict 2 the business numbers; links come from the conflict row', async () => {
    const seed = seedConflicts();
    const e = await makeEntry();
    expect((await syncOne('a', e)).status).toBe('accepted');
    const id1 = await storedConflict({ type: 'same_entry', entryId: e.entry_id, server: seed.c1.server, incoming: seed.c1.incoming });
    const p1 = await get(`/admin/conflicts/${id1}`);
    expect(p1.status).toBe(200);
    expect(p1.text).toContain('2 fields differ: People served (175 vs 180) and Note.');
    expect(p1.text).toContain('Show 2 matching fields');
    expect(p1.text).toContain(`href="/admin/review/${e.entry_id}"`);
    expect(p1.text).not.toContain(', version<');
    expect(p1.text).not.toContain('Not recorded in this copy');
    expect(p1.text).toContain('Resolved');
    expect(p1.text).toMatch(/Copy B<span class="conflict-side-role">: Sent later from a phone<\/span>\s*<span class="review-chip review-chip--kept">Kept<\/span>/);
    expect(p1.text).not.toContain('name="pick_');                // resolved: read only

    const a = await bizEntry({ reporting_month: nextMonth() }); const b = await bizEntry({ reporting_month: nextMonth() });
    expect((await syncOne('a', a)).status).toBe('accepted');
    expect((await syncOne('b', b)).status).toBe('accepted');
    const id2 = await storedConflict({ type: 'same_business_month', entryId: b.entry_id, otherId: a.entry_id, server: seed.c2.server, incoming: seed.c2.incoming });
    const p2 = await get(`/admin/conflicts/${id2}`);
    expect(p2.text).toContain('Two August 2026 reports for Test Conflict Shop');
    for (const t of ['Hours worked (500 vs 520)', 'Revenue (SBD 7,450 vs SBD 7,600)', 'Cost of goods (SBD 3,000 vs SBD 3,100)', 'Roadblocks (internal only)', 'Location (16 m apart)']) {
      expect(p2.text).toContain(t);
    }
    expect(p2.text).toContain('Show 4 matching fields');         // people served, employees, wages, other costs
    expect(p2.text).toContain(`href="/admin/review/${a.entry_id}"`);   // A = other_entry_id
    expect(p2.text).toContain(`href="/admin/review/${b.entry_id}"`);   // B = entry_id
  });

  it('old partial snapshots: "Not recorded in this copy", a pair still shows the metrics, and never "0 fields differ"', async () => {
    const e = await makeEntry();
    expect((await syncOne('a', e)).status).toBe('accepted');
    const id = await storedConflict({ type: 'same_entry', entryId: e.entry_id, server: { people_served: 175, version: 2 }, incoming: { people_served: 180, version: 1 } });
    const p = await get(`/admin/conflicts/${id}`);
    expect(p.text).toContain('1 field differs: People served (175 vs 180).');
    expect(p.text).toContain('Not recorded in this copy');
    expect(p.text).not.toMatch(/\b0 (of \d+ )?fields? differ/);
    expect(p.text).not.toContain('>—<');
    expect(p.text).not.toMatch(/<dd>—<\/dd>/);

    const id2 = await storedConflict({ type: 'same_entry', entryId: e.entry_id, server: { version: 2 }, incoming: { version: 1 } });
    const p2 = await get(`/admin/conflicts/${id2}`);
    expect(p2.text).toContain('No differences in the fields both copies have.');
    expect(p2.text).not.toMatch(/\b0 (of \d+ )?fields? differ/);

    const a = await bizEntry({ reporting_month: nextMonth() }); const b = await bizEntry({ reporting_month: nextMonth() });
    await syncOne('a', a); await syncOne('b', b);
    const id3 = await storedConflict({ type: 'same_business_month', entryId: b.entry_id, otherId: a.entry_id,
      server: { note: 'Only a note' }, incoming: seedConflicts().c2.incoming });
    const p3 = await get(`/admin/conflicts/${id3}`);
    for (const label of ['Employees', 'Hours worked', 'Revenue', 'Cost of goods', 'Wages', 'Other costs']) expect(p3.text).toContain(label);
    expect(p3.text).not.toMatch(/\b0 (of \d+ )?fields? differ/);
  });

  // =========================================================================
  // AI merge suggestion
  // =========================================================================
  const suggest = (conflictId, who = 'editor', form = {}) => post(`/admin/conflicts/${conflictId}/suggest`, form, who);
  const aiRows = async () => (await query(`SELECT status FROM ai_call_log WHERE feature = 'conflict_merge' ORDER BY call_id`)).rows.map((r) => r.status);

  it('Suggest a merge (fake AI): shows the suggestion and hints, logs the call, stores and resolves nothing', async () => {
    const se = await sameEntryConflict();
    const before = await entryRow(se.entryId);
    const calls = (await aiRows()).length;
    const res = await suggest(se.conflictId);
    expect(res.status).toBe(200);
    expect(res.text).toContain('Suggestion only. You decide.');
    expect(res.text).toContain('Fake suggestion: B is newer');
    expect(res.text).toContain('People served: keep B (15)');
    expect(res.text).toContain('name="use_people_served" value="B"');
    expect(res.text).toContain('name="use_note" value="B"');
    expect(res.text).not.toContain('name="use_entry_date"');     // the fake picks it, but it doesn't differ
    expect(res.text).toContain('What the app noticed');
    expect(await aiRows()).toHaveLength(calls + 1);
    expect((await aiRows()).at(-1)).toBe('ok');
    expect((await conflictRow(se.conflictId)).resolved_at).toBeNull();
    expect((await entryRow(se.entryId)).version).toBe(before.version);
    // Nothing about the suggestion is kept: a fresh GET shows the button again.
    expect((await get(`/admin/conflicts/${se.conflictId}`)).text).not.toContain('Fake suggestion');
    await resolve(se.conflictId, { action: 'all_left' });
  });

  it('"Use suggestion" only pre-fills the radios; nothing resolves until Resolve is pressed', async () => {
    const se = await sameEntryConflict();
    const page = await get(`/admin/conflicts/${se.conflictId}?use_people_served=B&use_note=B&use_entry_date=B&use_bogus=B&use_location=X`);
    expect(page.status).toBe(200);
    expect(page.text).toContain('Nothing has been saved.');
    expect(page.text).toMatch(/id="pick_people_served_right" name="pick_people_served" value="right" checked/);
    expect(page.text).toMatch(/id="pick_note_right" name="pick_note" value="right" checked/);
    expect(page.text).not.toMatch(/id="pick_note_left"[^>]* checked/);
    expect((await conflictRow(se.conflictId)).resolved_at).toBeNull();
    expect(await entryRow(se.entryId)).toMatchObject({ note: 'Reviewer fix', people_served: 10, version: 2 });
    // Then staff press Resolve with those choices.
    expect((await resolve(se.conflictId, { action: 'choices', pick_people_served: 'right', pick_note: 'right' })).status).toBe(303);
    expect(await entryRow(se.entryId)).toMatchObject({ note: 'Phone edit', people_served: 15, version: 3 });

    // A pair: the suggestion picks the report to keep.
    const pair = await pairConflict();
    const s = await suggest(pair.conflictId);
    expect(s.text).toContain('Suggested: keep report B.');
    expect(s.text).toContain('name="use_keep" value="B"');
    const pre = await get(`/admin/conflicts/${pair.conflictId}?use_keep=B`);
    expect(pre.text).toContain('name="keep" value="right" checked');
    expect((await conflictRow(pair.conflictId)).resolved_at).toBeNull();
    // Keeping B with no per-field picks keeps B's numbers (not A's).
    expect((await resolve(pair.conflictId, { action: 'choices', keep: 'right' })).status).toBe(303);
    expect(await conflictRow(pair.conflictId)).toMatchObject({ resolution: 'kept_incoming' });
    expect(await entryRow(pair.b.entry_id)).toMatchObject({ revenue: 1500, review_status: 'pending' });
    expect(await entryRow(pair.a.entry_id)).toMatchObject({ review_status: 'rejected' });
  });

  it('AI down or timing out: "No suggestion available. Choose manually." and the hints; the page still works', async () => {
    const se = await sameEntryConflict();
    const saved = process.env.AI_FAKE_FAIL;
    try {
      for (const fail of ['conflict_merge', 'timeout']) {
        process.env.AI_FAKE_FAIL = fail;
        const res = await suggest(se.conflictId);
        expect(res.status).toBe(200);
        expect(res.text).toContain('No suggestion available. Choose manually.');
        expect(res.text).toContain('A reviewer edited the server copy (A) in the admin pages.');
        expect(res.text).toContain('name="pick_note"');
      }
      expect((await aiRows()).slice(-2)).toEqual(['error', 'timeout']);
    } finally {
      process.env.AI_FAKE_FAIL = saved;
    }
    await resolve(se.conflictId, { action: 'all_left' });
  });

  it('a bad, partial or refused AI reply is ignored safely', async () => {
    const se = await sameEntryConflict();
    const stub = (text) => () => ({ complete: async () => ({ text }) });
    expect((await conflictsLib.suggestMerge({ conflictId: se.conflictId, makeAi: stub('Sure! Keep B.') })).status).toBe('unavailable');
    expect((await conflictsLib.suggestMerge({ conflictId: se.conflictId, makeAi: stub('{"summary": 5}') })).status).toBe('unavailable');
    const ok = await conflictsLib.suggestMerge({ conflictId: se.conflictId,
      makeAi: stub('{"summary":"Keep the reviewer’s count.","picks":{"people_served":"A","note":"maybe","entry_date":"B"}}') });
    expect(ok).toMatchObject({ status: 'ok', summary: 'Keep the reviewer’s count.', picks: { people_served: 'left' } });
    const refused = () => ({ complete: async () => { throw new aiLib.AiUnavailableError('refusal', null, { refused: true }); } });
    expect((await conflictsLib.suggestMerge({ conflictId: se.conflictId, makeAi: refused })).status).toBe('unavailable');
    const broken = () => ({ complete: async () => { throw new TypeError('boom'); } });
    expect((await conflictsLib.suggestMerge({ conflictId: se.conflictId, makeAi: broken })).status).toBe('unavailable');
    // What the stub was asked never names anyone.
    let sent;
    await conflictsLib.suggestMerge({ conflictId: se.conflictId, makeAi: () => ({ complete: async (a) => { sent = a; return { text: '{}' }; } }) });
    expect(sent.feature).toBe('conflict_merge');
    expect(sent.prompt).toContain('Agent A');
    for (const name of ['Test Field Agent', 'Test Editor', 'Test Conflict', '-9.43', '159.95']) expect(sent.prompt).not.toContain(name);
    expect((await conflictRow(se.conflictId)).resolved_at).toBeNull();
    await resolve(se.conflictId, { action: 'all_left' });
  });

  it('viewer cannot request a suggestion; missing CSRF and a foreign origin are refused; resolved conflicts get none', async () => {
    const se = await sameEntryConflict();
    const calls = (await aiRows()).length;
    const viewerPage = await get(`/admin/conflicts/${se.conflictId}`, 'viewer');
    expect(viewerPage.text).not.toContain('Suggest a merge');
    expect((await suggest(se.conflictId, 'viewer')).status).toBe(403);
    const noCsrf = await request(app).post(`/admin/conflicts/${se.conflictId}/suggest`).set('Host', HOST).set('Origin', ORIGIN)
      .set('Cookie', cookies.editor).type('form').send({});
    expect(noCsrf.status).toBe(403);
    const foreign = await request(app).post(`/admin/conflicts/${se.conflictId}/suggest`).set('Host', HOST).set('Origin', 'https://evil.example')
      .set('Cookie', cookies.editor).type('form').send({ _csrf: csrf.editor });
    expect(foreign.status).toBe(403);
    expect(await aiRows()).toHaveLength(calls);                  // no AI call was made
    await resolve(se.conflictId, { action: 'all_left' });
    const late = await suggest(se.conflictId);
    expect(late.status).toBe(409);
    expect(late.text).toContain('Already resolved');
    expect(await aiRows()).toHaveLength(calls);
  });
});
