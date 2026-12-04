// OKRs: the v_okr_* views (db/migrations/007_okr_views.sql, db/srca-website-schema.sql),
// lib/okr.js and the Goals page (/admin/okrs).
//  - the windows written into the views match OKR_TARGETS (so changing one
//    without the other fails here), and the site schema has the same views as 007;
//  - each view gives the expected pct on fixed data, and NULL (not an
//    error, not 0) when its base is empty;
//  - the bar partial says "Not enough data yet" for an empty base.
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import ejs from 'ejs';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb } from './helpers/db.js';
import okr from '../lib/okr.js';
import staffSession from './helpers/staff-session.js';

const { OKR_TARGETS, describeKr } = okr;
const ROOT = path.join(__dirname, '..');
// Git may check these SQL files out with CRLF on Windows; compare SQL content
// independent of the checkout's line-ending setting.
const migration = fs.readFileSync(path.join(ROOT, 'db/migrations/007_okr_views.sql'), 'utf8').replace(/\r\n/g, '\n');
const schema = fs.readFileSync(path.join(ROOT, 'db/srca-website-schema.sql'), 'utf8').replace(/\r\n/g, '\n');

// The text of one CREATE VIEW statement, up to its closing semicolon.
const viewSql = (sql, name) => {
  const m = sql.match(new RegExp(`CREATE OR REPLACE VIEW ${name} AS[\\s\\S]*?;\\n`));
  if (!m) throw new Error(`${name} not found`);
  return m[0];
};
const windows = (text) => [...text.matchAll(/interval '(\d+) days'/g)].map((m) => Number(m[1]));

describe('OKR windows and definitions', () => {
  it('OKR_TARGETS is the agreed constants object', () => {
    expect(OKR_TARGETS).toEqual({ activationPct: 80, retentionPct: 75, retentionWindowDays: 30, activationWindowDays: 7 });
  });

  it('the windows in the views match OKR_TARGETS (fails if they drift)', () => {
    for (const sql of [migration, schema]) {
      const act = windows(viewSql(sql, 'v_okr_activation'));
      expect(act.length).toBeGreaterThan(0);
      expect(new Set(act)).toEqual(new Set([OKR_TARGETS.activationWindowDays]));
      for (const name of ['v_okr_retention', 'v_okr_freshness']) {
        const w = windows(viewSql(sql, name));
        expect(w.length).toBeGreaterThan(0);
        expect(new Set(w)).toEqual(new Set([OKR_TARGETS.retentionWindowDays]));
      }
    }
  });

  it('db/srca-website-schema.sql has exactly the same views as migration 007', () => {
    for (const name of ['v_okr_activation', 'v_okr_retention', 'v_okr_freshness']) {
      expect(viewSql(schema, name)).toBe(viewSql(migration, name));
    }
  });

  it('migration 007 grants SELECT on each view to srca_app, like 004/005', () => {
    for (const name of ['v_okr_activation', 'v_okr_retention', 'v_okr_freshness']) {
      expect(migration).toContain(`GRANT SELECT ON TABLE ${name} TO srca_app;`);
    }
    expect(migration).toMatch(/IF EXISTS \(SELECT 1 FROM pg_roles WHERE rolname = 'srca_app'\)/);
  });
});

describe('okr-bar partial', () => {
  const render = (kr) => ejs.renderFile(path.join(ROOT, 'views/partials/okr-bar.ejs'), { kr, label: describeKr(kr) });
  const base = { key: 'activation', title: 'Activation', target: 80, unit: 'field staff' };

  it('states the numbers in the aria-label and the hidden table', async () => {
    const html = await render({ ...base, pct: 62.5, numerator: 5, denominator: 8 });
    expect(html).toContain('role="img" aria-label="Activation: 62.5%, 5 of 8 field staff. Target 80%."');
    expect(html).toMatch(/<table class="srca-visually-hidden">[\s\S]*62.5%[\s\S]*5 of 8 field staff[\s\S]*80%/);
    expect(html).toContain('class="okr-bar-fill" width="62.5%"');
    expect(html).toContain('class="okr-bar-target" x="80%"');
  });

  it('an empty base reads "not enough data yet", never 0%', async () => {
    const html = await render({ ...base, pct: null, numerator: 0, denominator: 0 });
    expect(html).toContain('aria-label="Activation: not enough data yet. Target 80%."');
    expect(html).toContain('Not enough data yet');
    expect(html).toContain('<th scope="row">Actual</th><td>Not enough data yet</td>');
    expect(html).not.toMatch(/Actual<\/th><td>0%/);
    expect(html).not.toContain('okr-bar-fill');
  });
});

describeDb('OKR views on fixed data', () => {
  let pool;
  let client;
  beforeAll(async () => {
    pool = (await import('../db/pool.js')).default.pool;
    client = await pool.connect();
    // Everything below runs in one transaction and is rolled back, so the
    // shared test database is left exactly as it was.
    await client.query('BEGIN');
  });
  afterAll(async () => {
    await client.query('ROLLBACK');
    client.release();
  });
  const row = async (view) => (await client.query(`SELECT numerator, denominator, pct FROM ${view}`)).rows[0];

  it('the live views carry the same windows as OKR_TARGETS', async () => {
    const def = async (v) => (await client.query('SELECT pg_get_viewdef($1::regclass) AS d', [v])).rows[0].d;
    expect(await def('v_okr_activation')).toContain(`'${OKR_TARGETS.activationWindowDays} days'::interval`);
    expect(await def('v_okr_retention')).toContain(`'${OKR_TARGETS.retentionWindowDays} days'::interval`);
  });

  it('an empty base gives NULL pct (no divide-by-zero error)', async () => {
    await client.query(`UPDATE app_user SET is_active = false WHERE role = 'field'`);
    await client.query(`UPDATE project SET status = 'closed'`);
    await client.query(`UPDATE business SET status = 'closed'`);
    for (const v of ['v_okr_activation', 'v_okr_retention', 'v_okr_freshness']) {
      expect(await row(v)).toEqual({ numerator: 0, denominator: 0, pct: null });
    }
  });

  it('gives the expected pct for each KR', async () => {
    const pillar = (await client.query(`SELECT pillar_id FROM pillar ORDER BY pillar_id LIMIT 1`)).rows[0].pillar_id;
    const { rows: [p] } = await client.query(
      `INSERT INTO project (pillar_id, name, slug, status) VALUES ($1, 'OKR project', $2, 'active') RETURNING project_id`,
      [pillar, `okr-${crypto.randomUUID()}`]);
    const { rows: [b] } = await client.query(
      `INSERT INTO business (project_id, pillar_id, name, slug, status) VALUES ($1, $2, 'OKR business', $3, 'operating') RETURNING business_id`,
      [p.project_id, pillar, `okr-b-${crypto.randomUUID()}`]);
    const agent = async (name, createdDaysAgo) => (await client.query(
      `INSERT INTO app_user (email, full_name, role, created_at) VALUES ($1, $2, 'field', now() - make_interval(days => $3)) RETURNING user_id`,
      [`okr-${name}-${crypto.randomUUID()}@example.org`, name, createdDaysAgo])).rows[0].user_id;
    const entry = (user, daysAgo, { status = 'approved', business = false } = {}) => client.query(
      `INSERT INTO field_entry (entry_id, project_id, business_id, entry_type, entry_date, recorded_by, recorded_at, review_status)
       VALUES ($1, $2, $3, 'visit', current_date, $4, now() - make_interval(days => $5), $6)`,
      [crypto.randomUUID(), business ? null : p.project_id, business ? b.business_id : null, user, daysAgo, status]);

    const a = await agent('A', 20); await entry(a, 18);                        // activated (2 days)
    const bb = await agent('B', 20); await entry(bb, 10);                      // late (10 days)
    const c = await agent('C', 20); await entry(c, 15, { status: 'pending' }); // never approved
    await agent('D', 3);                                                       // too new: not in base
    const f = await agent('F', 60); await entry(f, 50); await entry(f, 10);    // retained
    const g = await agent('G', 60); await entry(g, 45, { business: true });    // lapsed
    expect([a, bb, c, f, g].every(Boolean)).toBe(true);

    // Activation: base A, B, C, F, G (D is 3 days old); only A within 7 days.
    expect(await row('v_okr_activation')).toEqual({ numerator: 1, denominator: 5, pct: '20.0' });
    // Retention: base = first approved 30+ days ago = F, G; F came back.
    expect(await row('v_okr_retention')).toEqual({ numerator: 1, denominator: 2, pct: '50.0' });
    // Freshness: the project has entries this month, the business doesn't.
    expect(await row('v_okr_freshness')).toEqual({ numerator: 1, denominator: 2, pct: '50.0' });

    // lib/okr.js reads the same rows and turns pct into a number.
    const q = (text, params) => client.query(text, params);
    const krs = await okr.getKeyResults(q);
    expect(krs.map((k) => [k.key, k.pct, k.numerator, k.denominator, k.target]))
      .toEqual([['activation', 20, 1, 5, 80], ['retention', 50, 1, 2, 75]]);
  });
});

describeDb('/admin/okrs', () => {
  let app;
  let pool;
  let s;
  const email = `okr-editor-${crypto.randomUUID()}@example.org`;
  beforeAll(async () => {
    app = (await import('../app.js')).default;
    pool = (await import('../db/pool.js')).default.pool;
    const { rows: [u] } = await pool.query(`INSERT INTO app_user (email, full_name, role) VALUES ($1, 'OKR', 'viewer') RETURNING user_id`, [email]);
    s = await staffSession.createStaffSession(pool, { id: u.user_id, role: 'viewer' }, process.env.SESSION_SECRET);
  });
  afterAll(async () => {
    await pool.query(`DELETE FROM "session" WHERE sid = $1`, [s.sid]);
    await pool.query(`DELETE FROM app_user WHERE email = $1`, [email]);
  });

  it('a viewer can read it: KR cards, freshness, pipeline, and Goals is the current nav item', async () => {
    const res = await request(app).get('/admin/okrs').set('Host', 'okr.test').set('Cookie', s.cookie);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.text).toContain('<h1 id="page-title" class="srca-heading--hunter">Goals</h1>');
    for (const heading of ['Key results', 'Recent field reports', 'Supporter pipeline']) {
      expect(res.text).toContain(`class="srca-heading--sage-large">${heading}</h2>`);
    }
    for (const text of ['Activation', 'Retention', 'Partner/Donor', 'Target']) {
      expect(res.text).toContain(text);
    }
    expect(res.text.match(/<details class="okr-chart-calculation">\s*<summary class="srca-link">How we measure this<\/summary>/g)).toHaveLength(2);
    expect(res.text.match(/<p class="okr-chart-date">/g)).toHaveLength(2);
    expect(res.text).toMatch(/(?:<strong>\d+ places?<\/strong> (?:is|are) missing|Every place has) an approved field report from the last 30 days\./);
    expect(res.text.match(/class="okr-bar-svg"[^>]*role="img"/g)).toHaveLength(2);
    expect(res.text).toMatch(/href="\/admin\/okrs"[^>]*aria-current="page">Goals</);
    // Read-only: no forms in the page body (the header's Log out is the shell's).
    expect(res.text.match(/<main[\s\S]*<\/main>/)[0]).not.toMatch(/<form/);
  });

  it('not signed in -> sign-in page', async () => {
    const res = await request(app).get('/admin/okrs');
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe('/admin/login?next=%2Fadmin%2Fokrs');
  });
});
