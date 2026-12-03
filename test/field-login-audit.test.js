// Field sign-in on an APPEND-ONLY audit_log, as on RDS.
//
// On RDS the app connects as srca_app, which has only SELECT and INSERT on
// audit_log (by design: nobody using the app can rewrite history). An earlier
// lib/auth.js deleted a provisional 'field_login_fail' row after a right
// password, so every successful field sign-in returned 500 on RDS while all
// tests passed (the test database user owns the tables).
//
// This file runs the app's pool as a test role with the same audit_log
// rights (SELECT, INSERT; no UPDATE, DELETE or TRUNCATE) and full rights on
// everything else, then signs in through the real routes. It also scans the
// app's code for any UPDATE/DELETE aimed at audit_log.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { describeDb } from './helpers/db.js';

const require = createRequire(import.meta.url);
const ROLE = 'srca_audit_append_test';
const PASSWORD = 'Append-only audit test password 321';
const STAMP = Date.now();
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('no app code changes or deletes audit_log rows', () => {
  it('has no UPDATE, DELETE or TRUNCATE aimed at audit_log', () => {
    const hits = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) { if (entry.name !== 'node_modules') walk(full); continue; }
        if (!/\.(js|mjs|cjs|sql)$/.test(entry.name)) continue;
        const text = fs.readFileSync(full, 'utf8');
        for (const m of text.matchAll(/\b(UPDATE|DELETE\s+FROM|TRUNCATE(?:\s+TABLE)?)\s+(?:ONLY\s+)?(?:public\.)?audit_log\b/gi)) {
          hits.push(`${path.relative(ROOT, full)}: ${m[0]}`);
        }
      }
    };
    for (const dir of ['lib', 'routes', 'middleware', 'scripts', 'donor-site']) walk(path.join(ROOT, dir));
    walk(path.join(ROOT, 'db', 'seed'));
    expect(hits).toEqual([]);
  });
});

describeDb('field sign-in with SELECT + INSERT only on audit_log', () => {
  let owner; // the test database's owner, for setup and clean-up only
  let app;
  let auth;
  let query;
  const ids = {};

  beforeAll(async () => {
    owner = new pg.Client({ connectionString: process.env.DATABASE_URL_TEST });
    await owner.connect();
    await owner.query(`CREATE TABLE IF NOT EXISTS "session" ("sid" varchar NOT NULL COLLATE "default" PRIMARY KEY, "sess" json NOT NULL, "expire" timestamp(6) NOT NULL)`);
    await owner.query(`DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${ROLE}') THEN CREATE ROLE ${ROLE} NOLOGIN; END IF;
      END $$`);
    await owner.query(`GRANT ${ROLE} TO CURRENT_USER`).catch(() => {}); // already a member when we created it
    await owner.query(`GRANT USAGE ON SCHEMA public TO ${ROLE}`);
    await owner.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${ROLE}`);
    await owner.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${ROLE}`);
    // Exactly srca_app's audit_log rights on RDS.
    await owner.query(`REVOKE UPDATE, DELETE, TRUNCATE ON audit_log FROM ${ROLE}`);

    // This file's app (its own module instances) runs every query as ROLE.
    const url = new URL(process.env.DATABASE_URL_TEST);
    url.searchParams.set('options', `-c role=${ROLE}`);
    vi.stubEnv('DATABASE_URL', url.toString());
    vi.stubEnv('FIELD_STUB_PASSWORD', ''); // the real password check
    vi.stubEnv('MFA_ENCRYPTION_KEY', crypto.randomBytes(32).toString('hex'));
    ({ query } = require('../db/pool'));
    auth = require('../lib/auth');
    app = require('../app');

    const hash = await auth.hashPassword(PASSWORD);
    for (const key of ['ok', 'admin', 'lock', 'reset']) {
      const { rows: [u] } = await owner.query(
        `INSERT INTO app_user (email, full_name, role, password_hash) VALUES ($1, $2, 'field', $3) RETURNING user_id`,
        [`append-${key}-${STAMP}@example.org`, `Append ${key}`, hash]);
      ids[key] = u.user_id;
    }
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    const list = Object.values(ids);
    if (owner) {
      await owner.query('DELETE FROM field_session WHERE user_id = ANY($1)', [list]);
      await owner.query(`DELETE FROM audit_log WHERE user_id = ANY($1) OR (table_name = 'app_user' AND record_id = ANY($2::text[]))`, [list, list.map(String)]);
      await owner.query('DELETE FROM app_user WHERE user_id = ANY($1)', [list]);
      await owner.end();
    }
    await require('../db/pool').pool?.end();
  });

  const email = (key) => `append-${key}-${STAMP}@example.org`;
  const fieldLogin = (key, password = PASSWORD) => request(app).post('/field/api/login')
    .send({ email: email(key), password, device_id: crypto.randomUUID(), device_label: 'Test phone' });
  const rows = async (key, action) => (await owner.query(
    `SELECT count(*)::int AS n FROM audit_log WHERE action = $2 AND (record_id = $1 OR user_id = $3)`,
    [String(ids[key]), action, ids[key]])).rows[0].n;

  it('really runs as a role that can add audit rows but not change or delete them', async () => {
    const { rows: [me] } = await query('SELECT current_user AS u');
    expect(me.u).toBe(ROLE);
    await expect(query('DELETE FROM audit_log WHERE false')).rejects.toThrow(/permission denied/);
    await expect(query('UPDATE audit_log SET details = details WHERE false')).rejects.toThrow(/permission denied/);
  });

  it('/field: wrong passwords get 401 and a right one signs in (no 500), all recorded by INSERT', async () => {
    expect((await fieldLogin('ok', 'wrong')).status).toBe(401);
    expect((await fieldLogin('ok', 'wrong')).status).toBe(401);
    const res = await fieldLogin('ok');
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ role: 'field' });
    expect(await rows('ok', 'field_login_try')).toBe(3);
    expect(await rows('ok', 'field_login_fail')).toBe(2);
    expect(await rows('ok', 'field_login')).toBe(1);
    // The success started the count again.
    expect(await auth.isLockedOut(ids.ok)).toBe(false);
    expect((await query(RECENT, [ids.ok])).rows[0].n).toBe(0);
  });

  it('/admin/login: a field account’s right password goes on to the authenticator step (no 500)', async () => {
    const agent = request.agent(app);
    const page = await agent.get('/admin/login').expect(200);
    const csrf = page.text.match(/name="_csrf" value="([^"]+)"/)[1];
    const res = await agent.post('/admin/login').type('form').send({ email: email('admin'), password: PASSWORD, next: '/admin', _csrf: csrf });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/admin/enroll-mfa');
    expect(await rows('admin', 'field_login_try')).toBe(1);
    expect(await rows('admin', 'field_login')).toBe(1);
  });

  it('locks after 10 attempts in 15 minutes, with one lockout row, and refuses the right password', async () => {
    for (let i = 0; i < auth.LOCKOUT_FAILURES; i += 1) {
      expect(await auth.verifyPasswordAndTotp(email('lock'), 'wrong', '')).toBeNull();
    }
    expect(await auth.isLockedOut(ids.lock)).toBe(true);
    expect((await fieldLogin('lock')).status).toBe(401);
    expect(await auth.verifyPasswordAndTotp(email('lock'), 'wrong', '')).toBeNull();
    expect(await rows('lock', 'field_login_try')).toBe(10); // tries while locked aren't recorded
    expect(await rows('lock', 'field_login_fail')).toBe(10); // one per counted failure, never double
    expect(await rows('lock', 'field_lockout')).toBe(1);
    expect(await rows('lock', 'field_login')).toBe(0);
  });

  it('a successful sign-in resets the count without deleting anything', async () => {
    for (let i = 0; i < auth.LOCKOUT_FAILURES - 1; i += 1) await auth.verifyPasswordAndTotp(email('reset'), 'wrong', '');
    expect((await fieldLogin('reset')).status).toBe(200);
    for (let i = 0; i < auth.LOCKOUT_FAILURES - 1; i += 1) await auth.verifyPasswordAndTotp(email('reset'), 'wrong', '');
    expect(await auth.isLockedOut(ids.reset)).toBe(false);
    // Every row is still there: 9 + 1 + 9 tries, 18 failures.
    expect(await rows('reset', 'field_login_try')).toBe(19);
    expect(await rows('reset', 'field_login_fail')).toBe(18);
  });
});

// How many tries count right now (same rule as lib/auth.js).
const RECENT = `SELECT count(*)::int AS n FROM audit_log
  WHERE action = 'field_login_try' AND table_name = 'app_user' AND record_id = $1::int::text
    AND created_at > now() - interval '15 minutes'
    AND created_at > COALESCE((SELECT max(created_at) FROM audit_log WHERE action = 'field_login' AND user_id = $1::int), '-infinity')`;
