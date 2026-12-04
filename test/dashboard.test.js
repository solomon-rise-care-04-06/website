// "Needs action today" (lib/dashboard.js getActionItems) and the Overview
// that shows it (GET /admin, views/admin/overview-*.ejs).
import crypto from 'crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb } from './helpers/db.js';
import dashboard from '../lib/dashboard.js';
import staffSession from './helpers/staff-session.js';

const { ACTION_LINES, getActionItems } = dashboard;

// Fake lines with fixed counts, so the rules can be tested without a database.
const line = (key, permission, count) => ({
  key, label: `${key} label`, href: `/admin/${key}`, permission,
  count: typeof count === 'function' ? count : async () => count,
});

describe('getActionItems', () => {
  it('hides lines whose count is 0 and keeps the order', async () => {
    const lines = [line('a', 'field:review', 3), line('b', 'conflicts:resolve', 0), line('c', 'crm:read', 7)];
    const out = await getActionItems('editor', { lines });
    expect(out.items).toEqual([
      { key: 'a', label: 'a label', href: '/admin/a', count: 3 },
      { key: 'c', label: 'c label', href: '/admin/c', count: 7 },
    ]);
    expect(out.nothingToDo).toBe(false);
  });

  it('every count 0 -> nothingToDo', async () => {
    const out = await getActionItems('admin', { lines: [line('a', 'field:review', 0), line('b', 'crm:read', 0)] });
    expect(out).toEqual({ items: [], errors: [], nothingToDo: true });
  });

  it('shows each line only to roles with its permission (and never counts the others)', async () => {
    let counted = 0;
    const lines = [line('review', 'field:review', async () => { counted += 1; return 2; }), line('crm', 'crm:read', 5)];
    expect((await getActionItems('viewer', { lines })).items.map((i) => i.key)).toEqual(['crm']);
    expect(counted).toBe(0);
    expect((await getActionItems('editor', { lines })).items.map((i) => i.key)).toEqual(['review', 'crm']);
    expect((await getActionItems('field', { lines })).items).toEqual([]);
  });

  it('one failing count: the others still show, plus an error line', async () => {
    const lines = [line('ok', 'crm:read', 4), line('broken', 'crm:read', async () => { throw new Error('boom'); })];
    const out = await getActionItems('admin', { lines });
    expect(out.items.map((i) => i.key)).toEqual(['ok']);
    expect(out.errors).toEqual(['broken label']);
    expect(out.nothingToDo).toBe(false);
  });

  it('the real lines use the permissions the spec gives', () => {
    expect(Object.fromEntries(ACTION_LINES.map((l) => [l.key, [l.permission, l.href]]))).toEqual({
      review: ['field:review', '/admin/review?status=pending'],
      conflicts: ['conflicts:resolve', '/admin/conflicts'],
      inquiries: ['crm:read', '/admin/inquiries?needs_reply=1'],
      newsletters: ['supporter-drafts:read', '/admin/newsletters'],
      university: ['projects:edit', '/admin/projects/university'],
    });
  });
});

describeDb('Overview page', () => {
  let app;
  let pool;
  const made = {};
  const HOST = 'overview.test';

  beforeAll(async () => {
    app = (await import('../app.js')).default;
    pool = (await import('../db/pool.js')).default.pool;
    for (const role of ['admin', 'viewer']) {
      const email = `overview-${role}-${crypto.randomUUID()}@example.org`;
      const { rows: [u] } = await pool.query(
        `INSERT INTO app_user (email, full_name, role) VALUES ($1, 'Overview', $2) RETURNING user_id`, [email, role]);
      made[role] = { email, session: await staffSession.createStaffSession(pool, { id: u.user_id, role }, process.env.SESSION_SECRET) };
    }
  });
  afterAll(async () => {
    for (const m of Object.values(made)) {
      await pool.query(`DELETE FROM "session" WHERE sid = $1`, [m.session.sid]);
      await pool.query(`DELETE FROM app_user WHERE email = $1`, [m.email]);
    }
  });
  const get = (role) => request(app).get('/admin').set('Host', HOST).set('Cookie', made[role].session.cookie);

  it('shows goals, field metrics, and admin tool cards', async () => {
    const res = await get('admin');
    expect(res.status).toBe(200);
    expect(res.text).toContain('Field activity');
    expect(res.text).toContain('href="/admin/okrs">See all goals</a>');
    expect(res.text.match(/class="okr-summary-stat"/g)).toHaveLength(2);
    expect(res.text).toContain('<dt>Activation</dt>');
    expect(res.text).toContain('<dt>Retention</dt>');
    expect(res.text).toContain('Target 80%');
    expect(res.text).toContain('Target 75%');
    expect(res.text.match(/class="okr-bar-svg"[^>]*role="img"/g)).toHaveLength(2);
    expect(res.text.match(/class="admin-metric"/g)).toHaveLength(3);
    expect(res.text).toContain('class="srca-button" href="/admin/review?status=pending">Review queue');
    expect(res.text).toContain('class="srca-button" href="/admin/conflicts">View conflicts');
    expect(res.text).toContain('class="admin-tool-card" href="/admin/review"');
    expect(res.text).toContain('class="admin-tool-card" href="/admin/staff"');
    expect(res.text).toContain('class="admin-tool-card" href="/admin/audit"');
  });

  it('a viewer never gets the review or conflicts lines', async () => {
    // Make sure there IS a pending entry, so hiding it is the role, not the data.
    const { rows: [e] } = await pool.query(
      `INSERT INTO field_entry (entry_id, project_id, entry_type, entry_date, recorded_by, recorded_at)
       SELECT $1, (SELECT min(project_id) FROM project), 'visit', current_date,
              (SELECT user_id FROM app_user WHERE role = 'field' ORDER BY user_id LIMIT 1), now()
       RETURNING entry_id`, [crypto.randomUUID()]);
    try {
      const admin = await get('admin');
      expect(admin.text).toContain('href="/admin/review?status=pending"');
      expect(admin.text).not.toContain('Field entries waiting for review');
      const res = await get('viewer');
      expect(res.status).toBe(200);
      expect(res.text).toContain('Needs action today');
      expect(res.text).not.toContain('id="field-activity-title"');
      expect(res.text).toContain('class="admin-tool-card" href="/admin/review"');
      expect(res.text).not.toContain('class="admin-tool-card" href="/admin/staff"');
      expect(res.text).not.toContain('class="admin-tool-card" href="/admin/audit"');
      expect(res.text).not.toContain('Field entries waiting for review');
      expect(res.text).not.toContain('Open sync conflicts');
    } finally {
      await pool.query('DELETE FROM field_entry WHERE entry_id = $1', [e.entry_id]);
    }
  });

  it('if the OKR views fail, the strip hides and the page still loads', async () => {
    const client = await pool.connect();
    try {
      await client.query('ALTER VIEW v_okr_activation RENAME TO v_okr_activation_off');
      const res = await get('admin');
      expect(res.status).toBe(200);
      expect(res.text).not.toContain('See all goals');
      expect(res.text).toContain('Field activity');
    } finally {
      await client.query('ALTER VIEW v_okr_activation_off RENAME TO v_okr_activation');
      client.release();
    }
  });
});
