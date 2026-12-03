// db/seed/demo_okr_and_newsletter.sql and scripts/create-demo-newsletter.js.
//  - the seed can run twice: the second run adds and changes nothing;
//  - the script uses the fake AI driver (forced to the built-in template)
//    unless --real is passed, and never calls the paid API by default;
//  - the script is idempotent per period and only changes subject/summary.
import fs from 'fs';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb } from './helpers/db.js';
import demo from '../scripts/create-demo-newsletter.js';

const SEED = fs.readFileSync(path.join(__dirname, '..', 'db/seed/demo_okr_and_newsletter.sql'), 'utf8');

describeDb('demo seed', () => {
  let pool;
  let client;
  beforeAll(async () => {
    pool = (await import('../db/pool.js')).default.pool;
    client = await pool.connect();
    // In one transaction, rolled back at the end: the shared test database
    // keeps its own small seed.
    await client.query('BEGIN');
    // What db/seed.sql would provide: an active editor (the test seed has
    // one), project gizo-shelter-repair and businesses 1-3.
    const pillar = (await client.query(`SELECT pillar_id FROM pillar WHERE slug = 'job-creation'`)).rows[0].pillar_id;
    const { rows: [p] } = await client.query(
      `INSERT INTO project (pillar_id, name, slug, status, is_public, latitude, longitude)
       VALUES ($1, 'Gizo Shelter Repair', 'gizo-shelter-repair', 'planning', false, -8.103, 156.8419)
       ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name RETURNING project_id`, [pillar]);
    for (const id of [1, 2, 3]) {
      await client.query(
        `INSERT INTO business (business_id, project_id, pillar_id, name, slug, status, is_public)
         VALUES ($1, $2, $3, $4, $5, 'operating', $6) ON CONFLICT (business_id) DO NOTHING`,
        [id, p.project_id, pillar, `Demo business ${id}`, `demo-business-${id}-test`, id !== 3]);
    }
    await client.query(`UPDATE business SET is_public = false WHERE business_id = 3`);
  });
  afterAll(async () => {
    await client.query('ROLLBACK');
    client.release();
  });

  const snapshot = async () => (await client.query(`
    SELECT (SELECT count(*)::int FROM app_user WHERE email LIKE '%@demo.srca.invalid') AS staff,
           (SELECT count(*)::int FROM field_entry WHERE entry_id::text LIKE 'de300000-%') AS entries,
           (SELECT count(*)::int FROM field_entry WHERE entry_id::text LIKE 'de300000-%' AND review_status = 'approved') AS approved,
           (SELECT count(*)::int FROM business_metric WHERE entry_id::text LIKE 'de300000-%') AS metrics,
           (SELECT is_public FROM business WHERE business_id = 3) AS gizo_public,
           (SELECT count(*)::int FROM newsletter) AS newsletters,
           (SELECT string_agg(md5(row(e.*)::text), ',' ORDER BY e.entry_id) FROM field_entry e WHERE entry_id::text LIKE 'de300000-%') AS entry_hash`)).rows[0];

  it('runs twice; the second run adds and changes nothing', async () => {
    const before = await snapshot();
    await client.query(SEED);
    const first = await snapshot();
    expect(first).toMatchObject({ staff: 12, entries: 25, approved: 22, metrics: 3, gizo_public: true, newsletters: before.newsletters });
    await client.query(SEED);
    expect(await snapshot()).toEqual(first);
  });

  it('never writes a newsletter or body_html itself', () => {
    // The SQL itself, without comments (the header explains that it never
    // writes body_html, which would otherwise match).
    const sql = SEED.replace(/--.*$/gm, '');
    expect(sql).not.toMatch(/INSERT INTO newsletter/i);
    expect(sql).not.toMatch(/body_html/i);
  });

  it('every demo approval is by an editor, and staff have no password', async () => {
    const { rows: [r] } = await client.query(`
      SELECT bool_and(u.role = 'editor') AS editors
      FROM field_entry e JOIN app_user u ON u.user_id = e.reviewed_by WHERE e.entry_id::text LIKE 'de300000-%'`);
    expect(r.editors).toBe(true);
    const { rows: [s] } = await client.query(
      `SELECT bool_and(password_hash IS NULL AND is_active AND role = 'field') AS ok FROM app_user WHERE email LIKE '%@demo.srca.invalid'`);
    expect(s.ok).toBe(true);
  });
});

describe('create-demo-newsletter', () => {
  it('uses the fake driver by default (forced to the template), and the live one only with --real', () => {
    const calls = [];
    const createAi = (opts) => { calls.push(opts); return { driver: opts.driver }; };
    demo.makeAiFactory({ createAi })(1000);
    expect(calls[0]).toMatchObject({ driver: 'fake', failFeatures: 'newsletter_draft', timeoutMs: 1000 });
    demo.makeAiFactory({ real: true, createAi })(1000);
    expect(calls[1]).toMatchObject({ driver: 'anthropic' });
  });

  it('the default factory really is the fake driver: it fails over without a network call', async () => {
    const ai = demo.makeAiFactory()(1000);
    expect(ai.driver).toBe('fake');
    await expect(ai.complete({ feature: 'newsletter_draft', prompt: 'x' })).rejects.toMatchObject({ name: 'AiUnavailableError' });
  });

  const fakeDb = (existing) => {
    const queries = [];
    return {
      queries,
      query: async (text, params) => {
        queries.push([text, params]);
        if (/FROM newsletter WHERE period_start/.test(text)) return { rows: existing ? [existing] : [] };
        if (/SELECT body_html/.test(text)) return { rows: [{ body_html: '<p>from the pipeline</p>' }] };
        throw new Error(`unexpected query ${text}`);
      },
    };
  };

  it('makes a draft for the period, keeps the pipeline body, sets subject and summary, never publishes', async () => {
    const seen = {};
    const newsletter = {
      createDraft: async (args) => { seen.create = args; return { result: 'ok', id: 41, aiGenerated: false }; },
      saveDraft: async (args) => { seen.save = args; return { result: 'ok' }; },
      approveAndPublish: async () => { throw new Error('must not publish'); },
    };
    const logs = [];
    const out = await demo.run({ argv: [], newsletter, db: fakeDb(null), log: (m) => logs.push(m) });
    expect(out).toMatchObject({ result: 'ok', id: 41 });
    expect(seen.create).toMatchObject({ start: '2026-11-16', end: '2026-11-29' });
    expect(seen.create.makeAi(10).driver).toBe('fake');
    expect(seen.save).toEqual({ id: 41, subject: 'Three SRCA businesses: November update', summary: demo.SUMMARY, body: '<p>from the pipeline</p>' });
    expect(demo.SUMMARY.length).toBeGreaterThan(0);
    expect(demo.SUMMARY.length).toBeLessThanOrEqual(300);
    expect(logs.join('\n')).toContain('id 41');
  });

  it('an issue for the period already exists -> says so, changes nothing', async () => {
    const newsletter = { createDraft: async () => { throw new Error('must not create'); }, saveDraft: async () => { throw new Error('must not save'); } };
    const logs = [];
    const out = await demo.run({ argv: [], newsletter, db: fakeDb({ newsletter_id: 7, status: 'draft' }), log: (m) => logs.push(m) });
    expect(out).toEqual({ result: 'exists', id: 7 });
    expect(logs[0]).toContain('already exists: id 7');
  });
});
