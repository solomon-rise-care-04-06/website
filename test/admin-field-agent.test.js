import { randomBytes } from 'node:crypto';
import request from 'supertest';
import QRCode from 'qrcode';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import app from '../app.js';
import poolModule from '../db/pool.js';
import permissions from '../middleware/permissions.js';
import { describeDb } from './helpers/db.js';
import staffSession from './helpers/staff-session.js';
import totp from './helpers/totp.js';

const { pool, query } = poolModule;
const { totpCode } = totp;
const adminEmail = 'field-role-admin@example.org';
const changeEmail = 'field-role-editor@example.org';
const fieldEmail = 'field-role-agent@example.org';
const invalidEmail = 'field-role-invalid@example.org';
const password = 'Route-test password 123';

function csrf(page) {
  return page.text.match(/name="_csrf" value="([^"]+)"/)[1];
}

describeDb('Field agent provisioning', () => {
  let admin;
  let targetId;
  let agentId;
  let agent;
  let secret;
  let enrollmentStep;

  beforeAll(async () => {
    const { rows } = await query(
      "INSERT INTO app_user (email, full_name, role) VALUES ($1, 'Route Admin', 'admin'), ($2, 'Route Editor', 'editor') RETURNING user_id",
      [adminEmail, changeEmail]
    );
    targetId = rows[1].user_id;
    admin = await staffSession.createStaffSession(pool, { id: rows[0].user_id, role: 'admin' }, process.env.SESSION_SECRET);
  });

  beforeEach(() => vi.stubEnv('MFA_ENCRYPTION_KEY', randomBytes(32).toString('hex')));
  afterEach(() => vi.unstubAllEnvs());

  afterAll(async () => {
    const emails = [adminEmail, changeEmail, fieldEmail, invalidEmail];
    await query("DELETE FROM audit_log WHERE user_id IN (SELECT user_id FROM app_user WHERE email::text = ANY($1))", [emails]);
    await query("DELETE FROM app_user WHERE email::text = ANY($1)", [emails]);
  });

  async function staffPost(path, fields, location) {
    const page = await request(app).get('/admin/staff').set('Cookie', admin.cookie).expect(200);
    return request(app).post(path).set('Cookie', admin.cookie).type('form')
      .send({ ...fields, _csrf: csrf(page) }).expect(302).expect('Location', location);
  }

  async function createFieldAccount() {
    await staffPost('/admin/staff', {
      email: fieldEmail, full_name: 'Route Field Agent', role: 'field', password, password_confirm: password,
    }, '/admin/staff?notice=created');
    const { rows } = await query('SELECT user_id, role, mfa_enabled FROM app_user WHERE email = $1', [fieldEmail]);
    expect(rows[0]).toMatchObject({ role: 'field', mfa_enabled: false });
    return rows[0].user_id;
  }

  it('offers Field agent for create and role changes, and rejects unknown roles', async () => {
    const page = await request(app).get('/admin/staff').set('Cookie', admin.cookie).expect(200);
    expect(page.text).toContain('Field agent');
    expect(permissions.hasPermission('field', 'dashboard:view')).toBe(false);

    await staffPost('/admin/staff', {
      email: invalidEmail, full_name: 'Invalid Role', role: 'owner', password, password_confirm: password,
    }, '/admin/staff?error=invalid');
    await staffPost('/admin/staff/' + targetId + '/role', { role: 'owner' }, '/admin/staff?error=invalid');

    await staffPost('/admin/staff/' + targetId + '/role', { role: 'field' }, '/admin/staff?notice=role');
    expect((await query('SELECT role FROM app_user WHERE user_id = $1', [targetId])).rows[0].role).toBe('field');
    await staffPost('/admin/staff/' + targetId + '/role', { role: 'editor' }, '/admin/staff?notice=role');
  });

  it('creates a Field agent, hands off after enrollment and verification, and supports resetting MFA', async () => {
    agentId = await createFieldAccount();
    agent = request.agent(app);
    async function passwordStep(destination) {
      const page = await agent.get('/admin/login?next=/admin/staff').expect(200);
      await agent.post('/admin/login').type('form')
        .send({ email: fieldEmail, password, next: '/admin/staff', _csrf: csrf(page) })
        .expect(302).expect('Location', destination);
      return agent.get(destination).expect(200);
    }
    async function assertFieldOnly(page) {
      expect(page.text).toContain('You’re set up.');
      expect(page.text).toContain('href="/field"');
      await agent.get('/admin').expect(302).expect('Location', '/admin/login?next=%2Fadmin');
      await agent.get('/admin/enroll-mfa').expect(401);
    }
    let enrollment;
    const renderQr = vi.spyOn(QRCode, 'toDataURL');
    try {
      enrollment = await passwordStep('/admin/enroll-mfa');
      secret = enrollment.text.match(/<code>([A-Z2-7]+)<\/code>/)[1];
      const [[setupUri]] = renderQr.mock.calls;
      expect(setupUri.match(/[?&]issuer=([^&]+)/)?.[1]).toBe('Solomon%20Rise%20%26%20Care');
      // The note under the QR code; not shown when the QR code can't be drawn.
      expect(enrollment.text).toContain('<p class="mfa-note">');
      expect(enrollment.text).toContain('Scan this QR code with an authenticator app (Google Authenticator, Microsoft Authenticator or Authy)');
      renderQr.mockRejectedValueOnce(new Error('QR rendering failed'));
      const fallback = await agent.get('/admin/enroll-mfa').expect(200);
      expect(fallback.text).toContain('The QR code is unavailable.');
      expect(fallback.text).not.toContain('class="mfa-note"');
      expect(fallback.text).toContain('<details class="admin-enroll-manual" open>');
      expect(fallback.text).toContain(`<code>${secret}</code>`);
    } finally {
      renderQr.mockRestore();
    }
    enrollmentStep = Math.floor(Date.now() / 30_000);
    await assertFieldOnly(await agent.post('/admin/enroll-mfa').type('form')
      .send({ code: totpCode(secret, enrollmentStep), _csrf: csrf(enrollment) }).expect(200));

    const verify = await passwordStep('/admin/mfa');
    const nextStep = Math.max(enrollmentStep + 1, Math.floor(Date.now() / 30_000));
    await assertFieldOnly(await agent.post('/admin/mfa').type('form')
      .send({ code: totpCode(secret, nextStep), _csrf: csrf(verify) }).expect(200));

    await staffPost('/admin/staff/' + agentId + '/mfa-reset', {}, '/admin/staff?notice=mfaReset');
    const { rows } = await query('SELECT mfa_enabled, mfa_secret_enc, mfa_last_used_step FROM app_user WHERE user_id = $1', [agentId]);
    expect(rows[0]).toEqual({ mfa_enabled: false, mfa_secret_enc: null, mfa_last_used_step: null });
    // Sign-in attempt rows (field_login_try / field_login, lib/auth.js lockout) are left out: this checks the account changes.
    const audit = await query("SELECT action FROM audit_log WHERE table_name = 'app_user' AND record_id = $1 AND action NOT LIKE 'field_login%' ORDER BY audit_id", [String(agentId)]);
    expect(audit.rows.map(row => row.action)).toEqual(['account_create', 'mfa_enroll', 'mfa_verify', 'mfa_reset']);
    expect((await passwordStep('/admin/enroll-mfa')).text).toContain('Set up an authenticator (recommended)');
  });
});
