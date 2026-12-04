// MFA policy: required for admin, editor and viewer; recommended (optional)
// for field agents. Uses the REAL password + TOTP check (the test stub is
// switched off here), real hashed passwords and encrypted secrets.
import crypto, { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import app from '../app.js';
import { describeDb } from './helpers/db.js';
import totp from './helpers/totp.js';

// The app's own module instances (see test/crm-ai.test.js).
const require = createRequire(import.meta.url);
const { query } = require('../db/pool');
const auth = require('../lib/auth');
const { totpCode } = totp;

const PASSWORD = 'Optional-MFA test password 789';
const EMAILS = {
  fieldNoMfa: 'mfa-opt-field-plain@example.org',
  fieldMfa: 'mfa-opt-field-mfa@example.org',
  fieldMfaLimit: 'mfa-opt-field-mfa-limit@example.org',
  fieldSkip: 'mfa-opt-field-skip@example.org',
  fieldLock: 'mfa-opt-field-lock@example.org',
  admin: 'mfa-opt-admin@example.org',
  editor: 'mfa-opt-editor@example.org',
  viewer: 'mfa-opt-viewer@example.org',
};
const csrf = (page) => page.text.match(/name="_csrf" value="([^"]+)"/)[1];
const fieldLogin = (email, extra = {}) => request(app).post('/field/api/login')
  .send({ email, password: PASSWORD, device_id: crypto.randomUUID(), device_label: 'Test phone', ...extra });

describeDb('MFA optional for field agents', () => {
  const ids = {};
  let mfaKey;
  let fieldSecret;

  beforeAll(async () => {
    mfaKey = randomBytes(32).toString('hex');
    vi.stubEnv('MFA_ENCRYPTION_KEY', mfaKey);
    fieldSecret = auth.generateTotpSecret();
    const hash = await auth.hashPassword(PASSWORD);
    const rows = [
      ['fieldNoMfa', 'field', false], ['fieldMfa', 'field', true], ['fieldMfaLimit', 'field', true],
      ['fieldSkip', 'field', false], ['fieldLock', 'field', false],
      ['admin', 'admin', false], ['editor', 'editor', false], ['viewer', 'viewer', false],
    ];
    for (const [key, role, mfa] of rows) {
      const { rows: [u] } = await query(
        `INSERT INTO app_user (email, full_name, role, password_hash, mfa_enabled, mfa_secret_enc)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING user_id`,
        [EMAILS[key], `MFA ${key}`, role, hash, mfa, mfa ? auth.encryptTotpSecret(fieldSecret) : null]);
      ids[key] = u.user_id;
    }
    vi.unstubAllEnvs();
  });

  // The real check, not the FIELD_STUB_PASSWORD shortcut.
  beforeEach(() => {
    vi.stubEnv('FIELD_STUB_PASSWORD', '');
    vi.stubEnv('MFA_ENCRYPTION_KEY', mfaKey);
  });
  afterEach(() => vi.unstubAllEnvs());

  afterAll(async () => {
    const list = Object.values(ids);
    await query('DELETE FROM field_session WHERE user_id = ANY($1)', [list]);
    await query(`DELETE FROM audit_log WHERE user_id = ANY($1) OR (table_name = 'app_user' AND record_id = ANY($2::text[]))`, [list, list.map(String)]);
    await query('DELETE FROM app_user WHERE user_id = ANY($1)', [list]);
  });

  const audits = async (userId, action) => (await query(
    `SELECT count(*)::int AS n FROM audit_log WHERE table_name = 'app_user' AND record_id = $1 AND action = $2`,
    [String(userId), action])).rows[0].n;

  it('a field agent without an authenticator signs in to /field with the password alone', async () => {
    const res = await fieldLogin(EMAILS.fieldNoMfa, { prompt_for_code: true });
    expect(res.status).toBe(200);
    expect(res.body.user).toMatchObject({ role: 'field', mfa_enabled: false });
    // An empty code field is the same as no code.
    expect((await fieldLogin(EMAILS.fieldNoMfa, { code: '' })).status).toBe(200);
  });

  it('a field agent WITH an authenticator still needs the code (no downgrade)', async () => {
    const none = await fieldLogin(EMAILS.fieldMfa);
    const wrong = await fieldLogin(EMAILS.fieldMfa, { code: '000000' === totpCode(fieldSecret) ? '111111' : '000000' });
    const unknown = await fieldLogin('mfa-opt-nobody@example.org', { prompt_for_code: true });
    expect(none.status).toBe(401);
    expect(wrong.status).toBe(401);
    // One message for every failure.
    expect(none.body.error).toBe(unknown.body.error);
    expect(wrong.body.error).toBe(unknown.body.error);
    const badPassword = await fieldLogin(EMAILS.fieldMfa, { password: 'wrong password', prompt_for_code: true });
    expect(badPassword.status).toBe(401);
    expect(badPassword.body).toEqual(unknown.body);
    const prompt = await fieldLogin(EMAILS.fieldMfa, { prompt_for_code: true });
    expect(prompt.status).toBe(202);
    expect(prompt.body).toEqual({ code_required: true });
    expect((await query('SELECT session_id FROM field_session WHERE user_id = $1', [ids.fieldMfa])).rows).toHaveLength(0);
    const ok = await fieldLogin(EMAILS.fieldMfa, { code: totpCode(fieldSecret) });
    expect(ok.status).toBe(200);
    expect(ok.body.user.mfa_enabled).toBe(true);
  });

  it('a verified password prompt leaves the last code attempt available after nine failures', async () => {
    for (let i = 0; i < auth.LOCKOUT_FAILURES - 1; i += 1) {
      expect(await auth.verifyPasswordAndTotp(EMAILS.fieldMfaLimit, 'wrong password', '')).toBeNull();
    }
    const prompt = await fieldLogin(EMAILS.fieldMfaLimit, { prompt_for_code: true });
    expect(prompt.status).toBe(202);
    expect(await auth.isLockedOut(ids.fieldMfaLimit)).toBe(false);
    expect((await fieldLogin(EMAILS.fieldMfaLimit, { code: totpCode(fieldSecret) })).status).toBe(200);
  });

  it('admin, editor and viewer can never sign in without a code', async () => {
    for (const key of ['admin', 'editor', 'viewer']) {
      expect(await auth.verifyPasswordAndTotp(EMAILS[key], PASSWORD, '')).toBeNull();
      expect(await auth.verifyPasswordAndTotp(EMAILS[key], PASSWORD, '000000')).toBeNull();
    }
    expect(auth.codeRequired({ role: 'admin', mfa_enabled: false })).toBe(true);
    expect(auth.codeRequired({ role: 'editor', mfa_enabled: false })).toBe(true);
    expect(auth.codeRequired({ role: 'viewer', mfa_enabled: false })).toBe(true);
    expect(auth.codeRequired({ role: 'field', mfa_enabled: false })).toBe(false);
    expect(auth.codeRequired({ role: 'field', mfa_enabled: true })).toBe(true);
  });

  async function passwordStep(agent, email) {
    const page = await agent.get('/admin/login').expect(200);
    await agent.post('/admin/login').type('form')
      .send({ email, password: PASSWORD, next: '/admin', _csrf: csrf(page) })
      .expect(302).expect('Location', '/admin/enroll-mfa');
    return agent.get('/admin/enroll-mfa').expect(200);
  }

  it('admin, editor and viewer get no Skip button, and skipping is refused', async () => {
    for (const key of ['admin', 'editor', 'viewer']) {
      const agent = request.agent(app);
      const page = await passwordStep(agent, EMAILS[key]);
      expect(page.text).toContain('Set up your authenticator');
      expect(page.text).not.toContain('Skip for now');
      expect(page.text).not.toContain('(recommended)');
      await agent.post('/admin/enroll-mfa/skip').type('form').send({ _csrf: csrf(page) }).expect(403);
      // Still not signed in.
      await agent.get('/admin').expect(302);
      expect(await audits(ids[key], 'mfa_skip')).toBe(0);
    }
  });

  it('a field agent sees "(recommended)" and Skip for now; skipping is audited and lands on "You’re set up"', async () => {
    const agent = request.agent(app);
    const page = await passwordStep(agent, EMAILS.fieldSkip);
    expect(page.text).toContain('Set up an authenticator (recommended)');
    expect(page.text).toMatch(/<code>[A-Z2-7]+<\/code>/);
    expect(page.text).toContain('Skip for now');
    // CSRF is still required.
    await agent.post('/admin/enroll-mfa/skip').type('form').send({}).expect(403);
    const done = await agent.post('/admin/enroll-mfa/skip').type('form').send({ _csrf: csrf(page) }).expect(200);
    expect(done.text).toContain('You’re set up.');
    expect(done.text).toContain('href="/field"');
    expect(done.text).toContain('sign in with the same email and password');
    expect(await audits(ids.fieldSkip, 'mfa_skip')).toBe(1);
    // The skip doesn't open the staff workspace or turn anything on.
    await agent.get('/admin').expect(302);
    expect((await query('SELECT mfa_enabled FROM app_user WHERE user_id = $1', [ids.fieldSkip])).rows[0].mfa_enabled).toBe(false);
  });

  it('a field agent who enrolls instead gets an mfa_enroll audit row and needs the code from then on', async () => {
    const agent = request.agent(app);
    const page = await passwordStep(agent, EMAILS.fieldSkip);
    const secret = page.text.match(/<code>([A-Z2-7]+)<\/code>/)[1];
    const step = Math.floor(Date.now() / 30_000);
    const done = await agent.post('/admin/enroll-mfa').type('form')
      .send({ code: totpCode(secret, step), _csrf: csrf(page) }).expect(200);
    expect(done.text).toContain('a new code from your authenticator');
    expect(await audits(ids.fieldSkip, 'mfa_enroll')).toBe(1);
    expect(await auth.verifyPasswordAndTotp(EMAILS.fieldSkip, PASSWORD, '')).toBeNull();
  });

  it('locks a field account after 10 failed sign-ins in 15 minutes, with an audit row', async () => {
    for (let i = 0; i < auth.LOCKOUT_FAILURES; i += 1) {
      expect(await auth.verifyPasswordAndTotp(EMAILS.fieldLock, 'wrong password', '', { ip: '203.0.113.9' })).toBeNull();
    }
    expect(await audits(ids.fieldLock, 'field_login_fail')).toBe(10);
    expect(await audits(ids.fieldLock, 'field_lockout')).toBe(1);
    expect(await auth.isLockedOut(ids.fieldLock)).toBe(true);

    // The right password is refused now, with the usual single message,
    // on the field app and on /admin/login.
    const locked = await fieldLogin(EMAILS.fieldLock);
    const unknown = await fieldLogin('mfa-opt-nobody@example.org');
    expect(locked.status).toBe(401);
    expect(locked.body.error).toBe(unknown.body.error);
    const agent = request.agent(app);
    const page = await agent.get('/admin/login').expect(200);
    const adminTry = await agent.post('/admin/login').type('form')
      .send({ email: EMAILS.fieldLock, password: PASSWORD, next: '/admin', _csrf: csrf(page) }).expect(401);
    expect(adminTry.text).toContain('Email or password is incorrect.');
    // Only one lockout row, however many tries follow.
    expect(await audits(ids.fieldLock, 'field_lockout')).toBe(1);

    // After the window, the account opens again.
    await query(`UPDATE audit_log SET created_at = created_at - interval '16 minutes'
                  WHERE table_name = 'app_user' AND record_id = $1`, [String(ids.fieldLock)]);
    expect(await auth.isLockedOut(ids.fieldLock)).toBe(false);
    expect(await auth.verifyPasswordAndTotp(EMAILS.fieldLock, PASSWORD, '')).toMatchObject({ role: 'field' });
  });

  it('counts simultaneous failures safely: exactly 10 counted, one lockout row, extra guesses refused uncounted', async () => {
    const { rows: [u] } = await query(
      `INSERT INTO app_user (email, full_name, role, password_hash) VALUES ('mfa-opt-race@example.org', 'MFA race', 'field', $1) RETURNING user_id`,
      [await auth.hashPassword(PASSWORD)]);
    ids.race = u.user_id;
    // 14 wrong passwords at the same moment.
    const results = await Promise.all(Array.from({ length: 14 }, () => auth.verifyPasswordAndTotp('mfa-opt-race@example.org', 'wrong password', '')));
    expect(results.every((r) => r === null)).toBe(true);
    expect(await audits(ids.race, 'field_login_fail')).toBe(10);
    expect(await audits(ids.race, 'field_lockout')).toBe(1);
    // A correct sign-in during the lockout is refused and adds nothing.
    expect(await auth.verifyPasswordAndTotp('mfa-opt-race@example.org', PASSWORD, '')).toBeNull();
    expect(await audits(ids.race, 'field_login_fail')).toBe(10);
  });

  it('a successful sign-in leaves no failure row behind', async () => {
    const before = await audits(ids.fieldNoMfa, 'field_login_fail');
    expect(await auth.verifyPasswordAndTotp(EMAILS.fieldNoMfa, PASSWORD, '')).toMatchObject({ role: 'field' });
    expect(await audits(ids.fieldNoMfa, 'field_login_fail')).toBe(before);
  });

  it('the staff page shows On / Not set up / Not set up (optional), and admins can still reset MFA', async () => {
    const staffSession = require('./helpers/staff-session.js');
    const { pool } = require('../db/pool');
    const admin = await staffSession.createStaffSession(pool, { id: ids.admin, role: 'admin' }, process.env.SESSION_SECRET);
    const page = await request(app).get('/admin/staff').set('Cookie', admin.cookie).expect(200);
    const row = (email) => page.text.slice(page.text.indexOf(email), page.text.indexOf('</tr>', page.text.indexOf(email)));
    expect(row(EMAILS.fieldMfa)).toContain('>On</td>');
    expect(row(EMAILS.fieldNoMfa)).toContain('>Not set up (optional)</td>');
    expect(row(EMAILS.editor)).toContain('>Not set up</td>');
    const dialogId = `staff-access-${ids.fieldMfa}`;
    expect(row(EMAILS.fieldMfa)).toContain(`aria-controls="${dialogId}"`);
    const dialogStart = page.text.indexOf(`id="${dialogId}"`);
    expect(page.text.slice(dialogStart, page.text.indexOf('</dialog>', dialogStart))).toContain('Reset MFA');
    await request(app).post(`/admin/staff/${ids.fieldMfa}/mfa-reset`).set('Cookie', admin.cookie).type('form')
      .send({ _csrf: csrf(page) }).expect(302).expect('Location', '/admin/staff?notice=mfaReset');
    expect((await query('SELECT mfa_enabled FROM app_user WHERE user_id = $1', [ids.fieldMfa])).rows[0].mfa_enabled).toBe(false);
  });
});

// No database needed: the limit is read when routes/field-api.js loads.
describe('FIELD_LOGIN_RATE_LIMIT is ignored in production', () => {
  const { fieldLoginRateLimit } = require('../routes/field-api');

  it('the limit stays 10 with NODE_ENV=production, whatever the variable says', () => {
    expect(fieldLoginRateLimit({ NODE_ENV: 'production', FIELD_LOGIN_RATE_LIMIT: '50' })).toBe(10);
    expect(fieldLoginRateLimit({ NODE_ENV: 'production', FIELD_LOGIN_RATE_LIMIT: '1000000' })).toBe(10);
    expect(fieldLoginRateLimit({ NODE_ENV: 'production' })).toBe(10);
    // Outside production the test server may raise it; junk falls back to 10.
    expect(fieldLoginRateLimit({ NODE_ENV: 'test', FIELD_LOGIN_RATE_LIMIT: '50' })).toBe(50);
    expect(fieldLoginRateLimit({ NODE_ENV: 'test', FIELD_LOGIN_RATE_LIMIT: 'lots' })).toBe(10);
    expect(fieldLoginRateLimit({ NODE_ENV: 'test' })).toBe(10);
  });

  it('a router loaded with NODE_ENV=production and FIELD_LOGIN_RATE_LIMIT=50 refuses the 11th sign-in', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('FIELD_LOGIN_RATE_LIMIT', '50');
    const path = require.resolve('../routes/field-api');
    const cached = require.cache[path];
    delete require.cache[path];
    try {
      const router = require('../routes/field-api');
      const express = require('express');
      const mini = express().use(express.json()).use('/field/api', router);
      // Malformed bodies: refused by validation before any database work,
      // but the rate limiter (which runs first) still counts them.
      const statuses = [];
      for (let i = 0; i < 11; i += 1) statuses.push((await request(mini).post('/field/api/login').send({})).status);
      expect(statuses.slice(0, 10).every((s) => s === 400)).toBe(true);
      expect(statuses[10]).toBe(429);
    } finally {
      require.cache[path] = cached;
      vi.unstubAllEnvs();
    }
  });
});
