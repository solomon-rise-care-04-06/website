// Deleting staff accounts from /admin/staff (lib/staff-delete.js).
//
// Checks: admin only (editor gets 403, POST needs CSRF); the confirm page
// is a dry run that changes nothing and splits the ticked accounts into
// "will be deleted" and "can't be deleted"; an account with a field entry
// is kept; a test account with only audit rows, a phone sign-in and a
// browser session is deleted, its audit rows stay exactly as written, the
// delete is audited with its email, and /admin/audit shows that email;
// you can never delete yourself.
import crypto from 'crypto';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb } from './helpers/db.js';
import app from '../app.js';
import poolModule from '../db/pool.js';
import staffSession from './helpers/staff-session.js';

const { pool, query } = poolModule;
const { createStaffSession } = staffSession;
const SECRET = process.env.SESSION_SECRET;
const TAG = crypto.randomUUID().slice(0, 8);

describeDb('/admin/staff delete', () => {
  const ids = {};
  const s = {};
  const get = (p, who = 'admin') => request(app).get(p).set('Cookie', s[who].cookie);
  const post = (p, form, who = 'admin', { token = true } = {}) => request(app).post(p)
    .set('Cookie', s[who].cookie).type('form').send({ ...form, ...(token ? { _csrf: s[who].csrf } : {}) });
  const exists = async (id) => (await query('SELECT 1 FROM app_user WHERE user_id = $1', [id])).rowCount === 1;

  beforeAll(async () => {
    const mk = async (key, role) => {
      ids[key] = (await query(`INSERT INTO app_user (email, full_name, role) VALUES ($1, $2, $3) RETURNING user_id`,
        [`del-${key}-${TAG}@example.org`, `Del ${key} ${TAG}`, role])).rows[0].user_id;
    };
    await mk('admin', 'admin');
    await mk('editor', 'editor');
    await mk('unused', 'field');     // a test account: signed in, nothing recorded
    await mk('unused2', 'viewer');
    await mk('worker', 'field');     // has a field entry, so it must be kept
    for (const who of ['admin', 'editor']) s[who] = await createStaffSession(pool, { id: ids[who], role: who }, SECRET);

    // The unused account has history that isn't work: audit rows, a phone
    // sign-in and a staff browser session.
    await query(`INSERT INTO audit_log (user_id, action, table_name, record_id, details) VALUES ($1, 'login', 'app_user', $2, '{"how":"password"}')`, [ids.unused, String(ids.unused)]);
    await query(`INSERT INTO field_session (session_id, device_id, user_id, token_hash, expires_at)
                 VALUES ($1, $2, $3, $4, now() + interval '1 day')`,
      [crypto.randomUUID(), crypto.randomUUID(), ids.unused, crypto.randomBytes(32).toString('hex')]);
    await createStaffSession(pool, { id: ids.unused2, role: 'viewer' }, SECRET);

    const project = (await query(`SELECT project_id FROM project ORDER BY project_id LIMIT 1`)).rows[0].project_id;
    ids.entry = crypto.randomUUID();
    await query(`INSERT INTO field_entry (entry_id, project_id, entry_type, entry_date, recorded_by, recorded_at)
                 VALUES ($1, $2, 'visit', '2026-11-01', $3, now())`, [ids.entry, project, ids.worker]);
  });

  afterAll(async () => {
    await query(`DELETE FROM field_entry WHERE entry_id = $1`, [ids.entry]);
    await query(`DELETE FROM "session" WHERE sess->'user'->>'email' LIKE $1`, [`%${TAG}%`]);
    await query(`DELETE FROM audit_log WHERE user_id = ANY($1) OR (action = 'account_delete' AND record_id = ANY($2))`,
      [Object.values(ids).filter(Number.isInteger), Object.values(ids).filter(Number.isInteger).map(String)]);
    await query(`DELETE FROM app_user WHERE email LIKE $1`, [`%${TAG}%`]);
  });

  it('staff page: a Delete box for everyone but you, and a "Delete selected" button', async () => {
    const page = (await get('/admin/staff').expect(200)).text;
    expect(page).toContain(`name="ids" value="${ids.unused}"`);
    expect(page).not.toContain(`name="ids" value="${ids.admin}"`);
    expect(page).toContain('Delete selected accounts');
  });

  it('admin only, and the POST needs the CSRF token', async () => {
    expect((await get(`/admin/staff/delete?ids=${ids.unused}`, 'editor')).status).toBe(403);
    expect((await post('/admin/staff/delete', { ids: ids.unused }, 'editor')).status).toBe(403);
    expect((await post('/admin/staff/delete', { ids: ids.unused }, 'admin', { token: false })).status).toBe(403);
    expect(await exists(ids.unused)).toBe(true);
  });

  it('confirm page: a dry run that changes nothing; work is kept, yourself left out', async () => {
    const page = (await get(`/admin/staff/delete?ids=${ids.unused}&ids=${ids.worker}&ids=${ids.admin}`).expect(200)).text;
    expect(page).toContain('1 account will be deleted');
    expect(page).toContain(`del-unused-${TAG}@example.org`);
    expect(page).toContain("1 account can't be deleted");
    expect(page).toContain(`del-worker-${TAG}@example.org`);
    expect(page).toContain("you can't delete yourself");
    expect(page).toContain(`<input type="hidden" name="ids" value="${ids.unused}">`);
    expect(page).not.toContain(`<input type="hidden" name="ids" value="${ids.worker}">`);
    for (const id of [ids.unused, ids.worker, ids.admin]) expect(await exists(id)).toBe(true);
    expect((await query(`SELECT count(*)::int AS n FROM field_session WHERE user_id = $1`, [ids.unused])).rows[0].n).toBe(1);
  });

  it('nothing ticked goes back with a message', async () => {
    const res = await get('/admin/staff/delete').expect(302);
    expect(res.headers.location).toBe('/admin/staff?error=noneSelected');
    expect((await get('/admin/staff?error=noneSelected')).text).toContain('Tick at least one account to delete.');
  });

  it('deletes unused accounts, keeps the one with work, keeps the audit trail', async () => {
    const res = await post('/admin/staff/delete', { ids: [ids.unused, ids.unused2, ids.worker, ids.admin] }).expect(302);
    expect(res.headers.location).toBe('/admin/staff?notice=deleted&deleted=2&kept=1');
    expect((await get(res.headers.location)).text).toContain('2 accounts deleted. 1 kept because it has recorded work; disable it instead.');

    expect(await exists(ids.unused)).toBe(false);
    expect(await exists(ids.unused2)).toBe(false);
    expect(await exists(ids.worker)).toBe(true);
    expect(await exists(ids.admin)).toBe(true);
    expect((await query(`SELECT count(*)::int AS n FROM field_session WHERE user_id = $1`, [ids.unused])).rows[0].n).toBe(0);
    expect((await query(`SELECT count(*)::int AS n FROM "session" WHERE sess->'user'->>'user_id' = $1`, [String(ids.unused2)])).rows[0].n).toBe(0);

    // The account's own audit rows are untouched (append-only, #51).
    const kept = (await query(`SELECT user_id, details FROM audit_log WHERE action = 'login' AND record_id = $1`, [String(ids.unused)])).rows;
    expect(kept).toEqual([{ user_id: ids.unused, details: { how: 'password' } }]);
    const audit = (await query(`SELECT user_id, details FROM audit_log WHERE action = 'account_delete' AND record_id = $1`, [String(ids.unused)])).rows;
    expect(audit).toEqual([{ user_id: ids.admin, details: { email: `del-unused-${TAG}@example.org`, full_name: `Del unused ${TAG}`, role: 'field' } }]);
    expect((await query(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'account_delete' AND record_id = $1`, [String(ids.worker)])).rows[0].n).toBe(0);

    // /admin/audit names the deleted account from its account_delete row.
    const log = (await get('/admin/audit').expect(200)).text;
    expect(log).toContain(`del-unused-${TAG}@example.org (deleted)`);
  });
});
