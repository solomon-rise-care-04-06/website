// Field sign-in, bearer tokens and bootstrap (plan §3.2, §3.3 step 1, §8
// "field-auth"). Uses the verifyPasswordAndTotp stub in lib/auth.js, which
// in tests accepts FIELD_STUB_PASSWORD + code 000000.
import crypto from 'crypto';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { describeDb, hasTestDb } from './helpers/db.js';
import app from '../app.js';
import poolModule from '../db/pool.js';

const { pool, query } = poolModule;
const PASSWORD = process.env.FIELD_STUB_PASSWORD;
const login = (email, overrides = {}) =>
  request(app).post('/field/api/login').send({
    email, password: PASSWORD, code: '000000', device_id: crypto.randomUUID(), device_label: 'Test phone', ...overrides,
  });

describeDb('field sign-in and tokens', () => {
  let agentId;
  beforeAll(async () => {
    await query(`INSERT INTO app_user (email, full_name, role) VALUES ('viewer@example.org', 'Test Viewer', 'viewer') ON CONFLICT DO NOTHING`);
    agentId = (await query(`SELECT user_id FROM app_user WHERE email = 'agent@example.org'`)).rows[0].user_id;
  });
  afterAll(async () => {
    if (hasTestDb && pool) await pool.end();
  });

  it('signs a field agent in and stores only the token hash', async () => {
    const res = await login('agent@example.org');
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ full_name: 'Test Field Agent', role: 'field' });
    expect(res.body.token).toMatch(/^[A-Za-z0-9_-]{40,}$/);

    const { rows } = await query(`SELECT token_hash, expires_at - created_at AS ttl FROM field_session WHERE session_id = $1`, [res.body.session_id]);
    const expectedHash = crypto.createHash('sha256').update(res.body.token).digest('hex');
    expect(rows[0].token_hash).toBe(expectedHash);
    expect(rows[0].token_hash).not.toContain(res.body.token);
    expect(rows[0].ttl.days).toBe(30);
  });

  it('refuses a wrong password with the same message as an unknown email', async () => {
    // agent@example.org has no authenticator, so the code isn't checked for
    // it (MFA is optional for field agents; test/field-mfa-optional.test.js).
    const wrongPassword = await login('agent@example.org', { password: 'not the password' });
    const unknown = await login('nobody@example.org');
    expect(wrongPassword.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrongPassword.body.error).toBe(unknown.body.error);
  });

  it('rejects a malformed body before touching the database', async () => {
    const res = await login('agent@example.org', { code: '12', device_id: 'not-a-uuid' });
    expect(res.status).toBe(400);
    expect(res.body.fields.map((f) => f.path).sort()).toEqual(['code', 'device_id']);
  });

  it('does not let a viewer sign in on a phone', async () => {
    const res = await login('viewer@example.org');
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('role');
  });

  it('needs a token for the API', async () => {
    const res = await request(app).get('/field/api/bootstrap');
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('invalid');
  });

  it('returns 401 "revoked" once an admin signs the phone out', async () => {
    const { body } = await login('agent@example.org');
    await query(`UPDATE field_session SET revoked_at = now() WHERE session_id = $1`, [body.session_id]);
    const res = await request(app).get('/field/api/bootstrap').set('Authorization', `Bearer ${body.token}`);
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('revoked');
  });

  it('returns 401 "expired" after 30 days', async () => {
    const { body } = await login('agent@example.org');
    await query(`UPDATE field_session SET expires_at = now() - interval '1 second' WHERE session_id = $1`, [body.session_id]);
    const res = await request(app).get('/field/api/bootstrap').set('Authorization', `Bearer ${body.token}`);
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('expired');
  });

  it('bootstrap sends places with their pillar, and only this agent’s entry statuses', async () => {
    const { body } = await login('agent@example.org');
    const editorId = (await query(`SELECT user_id FROM app_user WHERE email = 'editor@example.org'`)).rows[0].user_id;
    const projectId = (await query(`SELECT project_id FROM project WHERE slug = 'test-school-literacy'`)).rows[0].project_id;
    const mine = crypto.randomUUID();
    const theirs = crypto.randomUUID();
    for (const [id, by] of [[mine, agentId], [theirs, editorId]]) {
      await query(
        `INSERT INTO field_entry (entry_id, project_id, entry_type, entry_date, recorded_by, recorded_at, review_status, review_note)
         VALUES ($1, $2, 'visit', CURRENT_DATE, $3, now(), 'rejected', 'Please add a photo')`,
        [id, projectId, by]
      );
    }

    const res = await request(app).get('/field/api/bootstrap').set('Authorization', `Bearer ${body.token}`);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.full).toBe(true);
    // Each business carries its project, so the phone can fill it in.
    const vendors = (await query(`SELECT project_id FROM project WHERE slug = 'test-market-vendors'`)).rows[0].project_id;
    expect(res.body.businesses.map((b) => [b.name, b.project_id])).toEqual([
      ['Test Bakery', vendors], ['Test Sewing Group', vendors],
    ]);
    // Cards carry their card_code (NOT NULL UNIQUE in the final schema).
    expect(res.body.cards.map((c) => [c.card_code, Object.keys(c.texts).sort()])).toEqual([['T-PRICE', ['en', 'pis']]]);
    expect(res.body.projects.map((p) => [p.name, p.pillar])).toContainEqual(['Test School Literacy', 'Education']);
    expect(res.body.businesses).toHaveLength(2);
    const ids = res.body.entries.map((e) => e.entry_id);
    expect(ids).toContain(mine);
    expect(ids).not.toContain(theirs);
    expect(res.body.entries.find((e) => e.entry_id === mine)).toMatchObject({ review_status: 'rejected', review_note: 'Please add a photo', has_open_conflict: false });

    // A follow-up call with since = server_time sends nothing that hasn't changed
    // (beyond the 5-minute overlap window, which is everything here; so we
    // check the shape instead: it's a partial answer).
    const again = await request(app).get(`/field/api/bootstrap?since=${encodeURIComponent(res.body.server_time)}`).set('Authorization', `Bearer ${body.token}`);
    expect(again.body.full).toBe(false);

    // 'since' far in the past vs future: the future one returns no places.
    const future = new Date(Date.now() + 3600_000).toISOString();
    const none = await request(app).get(`/field/api/bootstrap?since=${encodeURIComponent(future)}`).set('Authorization', `Bearer ${body.token}`);
    expect(none.body.projects).toHaveLength(0);
    expect(none.body.entries).toHaveLength(0);
  });

  it('logout revokes the token on the server', async () => {
    const { body } = await login('agent@example.org');
    const out = await request(app).post('/field/api/logout').set('Authorization', `Bearer ${body.token}`);
    expect(out.status).toBe(200);
    const res = await request(app).get('/field/api/bootstrap').set('Authorization', `Bearer ${body.token}`);
    expect(res.status).toBe(401);
  });
});
