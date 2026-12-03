// Drafts, publishing and history for business profiles and page text
// (lib/versions.js, routes/admin-content.js) and migration 005.
// Checks: publish archives the old version and updates the live text in one
// step; restore makes a draft and never publishes; the public text never
// shows a draft; limits and plain text are enforced on the server; viewers
// can read but not change; every change is audited; migration 005 archives
// duplicates (never deletes) and can run twice.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb } from './helpers/db.js';
import app from '../app.js';
import poolModule from '../db/pool.js';
import staffSession from './helpers/staff-session.js';
import versions from '../lib/versions.js';

const { pool, query } = poolModule;
const { createStaffSession } = staffSession;
const SECRET = process.env.SESSION_SECRET;
const HOST = 'content.test';
const ORIGIN = `http://${HOST}`;
const STAMP = Date.now();
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

describe('cleanText (no database)', () => {
  it('tidies spacing, keeps paragraphs, and refuses empty, too long, markup and control characters', () => {
    expect(versions.cleanText('  One. \r\n\r\n\r\n\r\nTwo.  \n', 50)).toEqual({ text: 'One.\n\nTwo.' });
    expect(versions.cleanText('   ', 50).error).toMatch(/Write some text/);
    expect(versions.cleanText('x'.repeat(51), 50).error).toMatch(/51 characters.*50/);
    expect(versions.cleanText('<script>alert(1)</script>', 500).error).toMatch(/plain text/);
    expect(versions.cleanText('Tab\u0007bell', 50).error).toMatch(/control characters/);
    expect(versions.paragraphs('One.\n\nTwo.\nstill two')).toEqual(['One.', 'Two.\nstill two']);
  });
});

describeDb('site content: drafts, publishing, history', () => {
  const s = {};
  const ids = {};
  const get = (p, who = 'editor') => request(app).get(p).set('Host', HOST).set('Cookie', s[who].cookie);
  const post = (p, form = {}, who = 'editor', { csrf = true } = {}) => request(app).post(p).set('Host', HOST).set('Origin', ORIGIN)
    .set('Cookie', s[who].cookie).type('form').send(csrf ? { _csrf: s[who].csrf, ...form } : form);
  const rows = async (table, col, id) => (await query(
    `SELECT version_id, status FROM ${table} WHERE ${col} = $1 ORDER BY version_id`, [id])).rows;
  const audits = async (action, table, versionIds) => (await query(
    `SELECT count(*)::int AS n FROM audit_log WHERE action = $1 AND table_name = $2 AND record_id = ANY($3::text[])`,
    [action, table, versionIds.map(String)])).rows[0].n;

  beforeAll(async () => {
    for (const role of ['admin', 'viewer', 'field']) {
      ids[role] = (await query(`INSERT INTO app_user (email, full_name, role) VALUES ($1, $2, $3) RETURNING user_id`,
        [`content-${role}-${STAMP}@example.org`, `Content ${role}`, role])).rows[0].user_id;
    }
    ids.editor = (await query(`SELECT user_id FROM app_user WHERE email = 'editor@example.org'`)).rows[0].user_id;
    for (const role of ['admin', 'editor', 'viewer', 'field']) {
      const made = await createStaffSession(pool, { id: ids[role], role }, SECRET);
      s[role] = { cookie: made.cookie, csrf: made.csrf };
    }
    const { rows: [b] } = await query(`
      INSERT INTO business (project_id, pillar_id, name, slug, what_it_does, status)
      SELECT project_id, pillar_id, 'Content Test Bakery', $1, 'Bakes bread.', 'operating' FROM project LIMIT 1
      RETURNING business_id`, [`content-test-${STAMP}`]);
    ids.business = b.business_id;
    const { rows: [c] } = await query(`INSERT INTO content_block (page_key, block_key, label, max_length)
      VALUES ('test', $1, 'Test: a block', 60) RETURNING block_id`, [`block-${STAMP}`]);
    ids.block = c.block_id;
  });

  afterAll(async () => {
    await query(`DELETE FROM audit_log WHERE details->>'id' IN ($1, $2) AND details->>'kind' IS NOT NULL`, [String(ids.business), String(ids.block)]);
    await query('DELETE FROM business WHERE business_id = $1', [ids.business]);
    await query('DELETE FROM content_block WHERE block_id = $1', [ids.block]);
    await query('DELETE FROM app_user WHERE user_id = ANY($1)', [[ids.admin, ids.viewer, ids.field]]);
  });

  it('a business: draft leaves the live text alone; publish swaps it in one step and archives the old one', async () => {
    const first = await post(`/admin/businesses/${ids.business}/draft`, { text: 'Bakes bread and buns.' }).expect(303);
    expect(first.headers.location).toBe(`/admin/businesses/${ids.business}#draft-title`);
    // Saving again edits the same draft rather than adding another.
    await post(`/admin/businesses/${ids.business}/draft`, { text: 'Bakes bread and buns for schools.' }).expect(303);
    expect((await query('SELECT what_it_does FROM business WHERE business_id = $1', [ids.business])).rows[0].what_it_does).toBe('Bakes bread.');
    expect((await rows('business_version', 'business_id', ids.business)).map((r) => r.status)).toEqual(['draft']);

    await post(`/admin/businesses/${ids.business}/publish`).expect(303);
    expect((await query('SELECT what_it_does FROM business WHERE business_id = $1', [ids.business])).rows[0].what_it_does)
      .toBe('Bakes bread and buns for schools.');

    await post(`/admin/businesses/${ids.business}/draft`, { text: 'Bakes bread, buns and cakes.' }).expect(303);
    await post(`/admin/businesses/${ids.business}/publish`, {}, 'admin').expect(303);
    const all = await rows('business_version', 'business_id', ids.business);
    expect(all.map((r) => r.status)).toEqual(['archived', 'published']);
    expect(await audits('publish', 'business_version', all.map((r) => r.version_id))).toBe(2);
    expect(await audits('draft_save', 'business_version', all.map((r) => r.version_id))).toBeGreaterThanOrEqual(2);

    const page = await get(`/admin/businesses/${ids.business}`).expect(200);
    expect(page.text).toContain('Bakes bread, buns and cakes.');
    expect(page.text).toContain('Restore as draft');
  });

  it('restore puts an older version back as a draft and does NOT publish it', async () => {
    const [old] = await rows('business_version', 'business_id', ids.business);
    await post(`/admin/businesses/${ids.business}/restore/${old.version_id}`).expect(303);
    expect((await query('SELECT what_it_does FROM business WHERE business_id = $1', [ids.business])).rows[0].what_it_does)
      .toBe('Bakes bread, buns and cakes.');
    const { rows: [draft] } = await query(`SELECT what_it_does FROM business_version WHERE business_id = $1 AND status = 'draft'`, [ids.business]);
    expect(draft.what_it_does).toBe('Bakes bread and buns for schools.');
    // Only older versions, and only this item's own versions.
    const live = (await rows('business_version', 'business_id', ids.business)).find((r) => r.status === 'published');
    expect((await post(`/admin/businesses/${ids.business}/restore/${live.version_id}`).expect(400)).text).toContain('Only an older version');
    const other = (await query(`SELECT version_id FROM business_version WHERE business_id <> $1 LIMIT 1`, [ids.business])).rows[0];
    if (other) await post(`/admin/businesses/${ids.business}/restore/${other.version_id}`).expect(404);
  });

  it('page text: max_length and plain text are enforced on the server, and the typed text comes back', async () => {
    const long = await post(`/admin/pages/${ids.block}/draft`, { text: 'x'.repeat(61) }).expect(400);
    expect(long.text).toContain('The most this place can show is 60');
    expect(long.text).toContain('x'.repeat(61)); // nothing typed is lost
    const html = await post(`/admin/pages/${ids.block}/draft`, { text: 'Hello <b>there</b>' }).expect(400);
    expect(html.text).toContain('Use plain text only');
    expect((await rows('content_version', 'block_id', ids.block))).toEqual([]);
    // Nothing to publish yet.
    expect((await post(`/admin/pages/${ids.block}/publish`).expect(400)).text).toContain('no draft to publish');
  });

  it('getPublishedBlock returns only published text, never a draft', async () => {
    const key = `block-${STAMP}`;
    expect(await versions.getPublishedBlock('test', key)).toBeNull();
    await post(`/admin/pages/${ids.block}/draft`, { text: 'First words.' }).expect(303);
    expect(await versions.getPublishedBlock('test', key)).toBeNull();
    await post(`/admin/pages/${ids.block}/publish`).expect(303);
    expect(await versions.getPublishedBlock('test', key)).toBe('First words.');
    await post(`/admin/pages/${ids.block}/draft`, { text: 'Second words.' }).expect(303);
    expect(await versions.getPublishedBlock('test', key)).toBe('First words.');
    // The same text as live isn't a change.
    expect((await post(`/admin/pages/${ids.block}/draft`, { text: 'First words.' }).expect(400)).text).toContain('same as the live text');
    expect(await versions.getPublishedBlock('test', 'no-such-block')).toBeNull();
  });

  it('viewers read every page but every change gets 403; POSTs need the CSRF token', async () => {
    const list = await get('/admin/content', 'viewer').expect(200);
    expect(list.text).toContain('Content Test Bakery');
    expect(list.text).toContain('href="/admin/content" aria-current="page"');
    const item = await get(`/admin/businesses/${ids.business}`, 'viewer').expect(200);
    expect(item.text).not.toContain('Save draft');
    expect(item.text).not.toContain('Restore as draft');
    const before = await rows('business_version', 'business_id', ids.business);
    await post(`/admin/businesses/${ids.business}/draft`, { text: 'Viewer text.' }, 'viewer').expect(403);
    await post(`/admin/businesses/${ids.business}/publish`, {}, 'viewer').expect(403);
    await post(`/admin/pages/${ids.block}/publish`, {}, 'viewer').expect(403);
    await post(`/admin/businesses/${ids.business}/draft`, { text: 'No token.' }, 'editor', { csrf: false }).expect(403);
    expect(await rows('business_version', 'business_id', ids.business)).toEqual(before);
    await get('/admin/businesses/abc').expect(404);
    await get('/admin/pages/999999999').expect(404);
  });

  it('Field agents can save drafts and view history, but cannot publish', async () => {
    const list = await get('/admin/content', 'field').expect(200);
    expect(list.text).toContain('Content Test Bakery');
    const item = await get(`/admin/businesses/${ids.business}`, 'field').expect(200);
    expect(item.text).toContain('Save draft');
    expect(item.text).toContain('History');
    expect(item.text).not.toContain('Publish draft');

    await post(`/admin/businesses/${ids.business}/draft`, { text: 'Prepared by a field agent.' }, 'field').expect(303);
    await post(`/admin/businesses/${ids.business}/publish`, {}, 'field').expect(403);
    await post(`/admin/businesses/${ids.business}/draft`, { text: 'Viewer cannot create this.' }, 'viewer').expect(403);
  });

  it('only one draft and one published version per item, enforced by the database', async () => {
    await expect(query(`INSERT INTO content_version (block_id, body, status, created_by) VALUES ($1, 'Dup', 'draft', $2)`, [ids.block, ids.editor]))
      .rejects.toThrow(/content_version_one_draft/);
    await expect(query(`INSERT INTO business_version (business_id, what_it_does, status, created_by) VALUES ($1, 'Dup', 'published', $2)`, [ids.business, ids.editor]))
      .rejects.toThrow(/business_version_one_published/);
  });
});

describeDb('migration 005_site_versions.sql', () => {
  const sql = fs.readFileSync(path.join(ROOT, 'db/migrations/005_site_versions.sql'), 'utf8');
  const body = sql.replace(/^BEGIN;$/m, '').replace(/^COMMIT;$/m, '');
  const INDEXES = ['business_version_one_draft', 'business_version_one_published', 'content_version_one_draft',
    'content_version_one_published', 'story_version_one_draft', 'story_version_one_published'];

  it('is one transaction, says why, archives instead of deleting, and db:init never runs it', () => {
    expect(sql).toMatch(/^BEGIN;$/m);
    expect(sql).toMatch(/^COMMIT;$/m);
    expect(sql).toMatch(/^-- Why:/m);
    expect(sql).not.toMatch(/^\s*DELETE\s+FROM/im);
    expect(sql).toMatch(/IF EXISTS \(SELECT 1 FROM pg_roles WHERE rolname = 'srca_app'\)/);
    expect(fs.readFileSync(path.join(ROOT, 'scripts/init-db.js'), 'utf8')).not.toMatch(/migrations/);
  });

  it('on an old database: keeps the newest draft and published version, archives the rest, deletes nothing, runs twice', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const name of INDEXES) await client.query(`DROP INDEX ${name}`);
      const { rows: [u] } = await client.query(`SELECT user_id FROM app_user ORDER BY user_id LIMIT 1`);
      const { rows: [b] } = await client.query(`
        INSERT INTO business (project_id, pillar_id, name, slug) SELECT project_id, pillar_id, 'Dup Biz', $1 FROM project LIMIT 1
        RETURNING business_id`, [`dup-${STAMP}`]);
      const add = (text, status, at) => client.query(`
        INSERT INTO business_version (business_id, what_it_does, status, created_by, created_at, published_at)
        VALUES ($1, $2, $3::varchar, $4, $5::timestamptz, CASE WHEN $3::varchar = 'published' THEN $5::timestamptz END) RETURNING version_id`,
      [b.business_id, text, status, u.user_id, at]).then((r) => r.rows[0].version_id);
      const p1 = await add('Old live', 'published', '2026-01-01');
      const p2 = await add('New live', 'published', '2026-02-01');
      const d1 = await add('Old draft', 'draft', '2026-03-01');
      const d2 = await add('New draft', 'draft', '2026-04-01');
      const countBefore = (await client.query('SELECT count(*)::int AS n FROM business_version')).rows[0].n;

      await client.query(body);
      await client.query(body); // safe to run again
      const status = async (id) => (await client.query('SELECT status FROM business_version WHERE version_id = $1', [id])).rows[0].status;
      expect([await status(p1), await status(p2), await status(d1), await status(d2)]).toEqual(['archived', 'published', 'archived', 'draft']);
      expect((await client.query('SELECT count(*)::int AS n FROM business_version')).rows[0].n).toBe(countBefore);
      const { rows: idx } = await client.query(`SELECT indexname FROM pg_indexes WHERE indexname = ANY($1) ORDER BY 1`, [INDEXES]);
      expect(idx.map((r) => r.indexname)).toEqual([...INDEXES].sort());
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
