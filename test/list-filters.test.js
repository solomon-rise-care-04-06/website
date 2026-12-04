// lib/list-filters.js: parsing (zod), the SQL it builds, and the review and
// Open projects lists using it end to end.
import crypto from 'crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb } from './helpers/db.js';
import app from '../app.js';
import poolModule from '../db/pool.js';
import staffSession from './helpers/staff-session.js';
import lf from '../lib/list-filters.js';

const { pool, query } = poolModule;
const { createStaffSession } = staffSession;
const { parseFilters, buildWhere, matchRow, toQuery } = lf;

const SPEC = {
  q: { kind: 'search', label: 'Search', columns: ['p.name', 'e.note'] },
  project: { kind: 'id', label: 'Project', column: 'p.project_id' },
  pillar: { kind: 'slug', label: 'Pillar', column: 'pl.slug' },
  type: { kind: 'enum', label: 'Entry type', column: 'e.entry_type', values: ['visit', 'story'] },
  from: { kind: 'date', label: 'From', column: 'e.entry_date', op: '>=' },
  to: { kind: 'date', label: 'To', column: 'e.entry_date', op: '<=' },
};

describe('parseFilters: valid input', () => {
  it('keeps good values, trims, turns ids into numbers, skips blanks', () => {
    const out = parseFilters(SPEC, { q: '  clinic  ', project: '12', pillar: 'clean-water', type: 'visit', from: '2026-01-01', to: '2026-02-01', page: '3', extra: 'x' });
    expect(out).toEqual({
      values: { q: 'clinic', project: 12, pillar: 'clean-water', type: 'visit', from: '2026-01-01', to: '2026-02-01' },
      errors: [], active: true,
    });
    expect(parseFilters(SPEC, { q: '   ', type: '' })).toEqual({ values: {}, errors: [], active: false });
    expect(parseFilters(SPEC, {})).toEqual({ values: {}, errors: [], active: false });
  });
});

describe('parseFilters: invalid input is dropped and reported, never guessed at', () => {
  it.each([
    [{ type: 'meeting' }, 'type'],
    [{ project: '0' }, 'project'],
    [{ project: '-4' }, 'project'],
    [{ project: '1.5' }, 'project'],
    [{ project: '99999999999' }, 'project'],
    [{ pillar: 'Clean Water' }, 'pillar'],
    [{ from: '2026-02-30' }, 'from'],
    [{ from: '01/02/2026' }, 'from'],
    [{ q: 'x'.repeat(101) }, 'q'],
    [{ type: ['visit', 'story'] }, 'type'],
    [{ q: { $ne: 1 } }, 'q'],
  ])('%j', (input, key) => {
    const out = parseFilters(SPEC, input);
    expect(out.values).toEqual({});
    expect(out.errors.map((e) => e.key)).toEqual([key]);
    expect(out.errors[0].message).toBeTruthy();
  });

  it('a from-date after the to-date: both dropped, one message', () => {
    const out = parseFilters(SPEC, { from: '2026-03-01', to: '2026-01-01', type: 'story' });
    expect(out.values).toEqual({ type: 'story' });
    expect(out.errors).toEqual([{ key: 'from', label: 'From', message: 'From is after To.' }]);
  });
});

describe('buildWhere: placeholders only, user text never in the SQL', () => {
  it('builds one condition per filter, numbered after the params you already have', () => {
    const params = ['pending'];
    const { clauses } = buildWhere(SPEC, { q: 'clinic', project: 3, type: 'visit', from: '2026-01-01' }, params);
    expect(clauses).toEqual([
      "(p.name ILIKE $2 ESCAPE '\\' OR e.note ILIKE $2 ESCAPE '\\')",
      'p.project_id = $3',
      'e.entry_type = $4',
      'e.entry_date >= $5::date',
    ]);
    expect(params).toEqual(['pending', '%clinic%', 3, 'visit', '2026-01-01']);
  });

  it('every search word must match; at most 5 words', () => {
    const { clauses, params } = buildWhere(SPEC, { q: 'a b c d e f g' });
    expect(clauses).toHaveLength(5);
    expect(params).toEqual(['%a%', '%b%', '%c%', '%d%', '%e%']);
  });

  it.each([
    "x' OR '1'='1",
    "'; DROP TABLE field_entry; --",
    '%',
    '_',
    'back\\slash',
    '$1',
  ])('injection-looking search %j stays a parameter, wildcards escaped', (q) => {
    const parsed = parseFilters(SPEC, { q });
    const { clauses, params } = buildWhere(SPEC, parsed.values);
    for (const c of clauses) {
      expect(c.replace(/\$\d+/g, '')).not.toContain(q);
      expect(c).toMatch(/^\(p\.name ILIKE \$\d+ ESCAPE '\\' OR e\.note ILIKE \$\d+ ESCAPE '\\'\)$/);
    }
    if (q === '%') expect(params).toEqual(['%\\%%']);
    if (q === '_') expect(params).toEqual(['%\\_%']);
    if (q === 'back\\slash') expect(params).toEqual(['%back\\\\slash%']);
  });

  it('a bad enum or id never reaches buildWhere', () => {
    const parsed = parseFilters(SPEC, { type: "visit' OR 1=1 --", project: '1; DELETE FROM project' });
    expect(parsed.values).toEqual({});
    expect(buildWhere(SPEC, parsed.values)).toEqual({ clauses: [], params: [] });
  });
});

describe('matchRow and toQuery', () => {
  it('matchRow applies the same rules in JS', () => {
    const v = { q: 'school lib', pillar: 'education' };
    expect(matchRow(SPEC, v, { q: ['Tanagai School Library'], pillar: 'education' })).toBe(true);
    expect(matchRow(SPEC, v, { q: ['Tanagai School'], pillar: 'education' })).toBe(false);
    expect(matchRow(SPEC, v, { q: ['School Library'], pillar: 'health' })).toBe(false);
    expect(matchRow(SPEC, {}, { q: ['anything'] })).toBe(true);
  });

  it('toQuery encodes values, drops blanks, never adds page unless asked', () => {
    expect(toQuery({ q: 'a&b c', type: 'visit' }, { status: 'pending' })).toBe('q=a%26b%20c&type=visit&status=pending');
    expect(toQuery({ q: undefined, project: 4 }, { page: 2 })).toBe('project=4&page=2');
    expect(toQuery({})).toBe('');
  });
});

describeDb('the two lists use it', () => {
  const TAG = crypto.randomUUID().slice(0, 8);
  const ids = {};
  let cookie;

  beforeAll(async () => {
    ids.admin = (await query(`INSERT INTO app_user (email, full_name, role) VALUES ($1, 'LF Admin', 'admin') RETURNING user_id`,
      [`lf-admin-${TAG}@example.org`])).rows[0].user_id;
    cookie = (await createStaffSession(pool, { id: ids.admin, role: 'admin' }, process.env.SESSION_SECRET)).cookie;
    const pillar = (await query(`SELECT pillar_id, slug FROM pillar ORDER BY sort_order LIMIT 1`)).rows[0];
    ids.pillarSlug = pillar.slug;
    ids.project = (await query(`INSERT INTO project (name, slug, pillar_id, status) VALUES ($1, $2, $3, 'active') RETURNING project_id`,
      [`LF Clinic ${TAG}`, `lf-clinic-${TAG}`, pillar.pillar_id])).rows[0].project_id;
    ids.entries = [];
    for (const [note, type, date] of [['Clinic roof fixed', 'visit', '2026-11-02'], ['Story about the nurse', 'story', '2026-11-20']]) {
      const id = crypto.randomUUID();
      await query(`INSERT INTO field_entry (entry_id, project_id, entry_type, entry_date, note, recorded_by, recorded_at)
                   VALUES ($1, $2, $3, $4, $5, $6, now())`, [id, ids.project, type, date, `${note} ${TAG}`, ids.admin]);
      ids.entries.push(id);
    }
  });

  afterAll(async () => {
    await query(`DELETE FROM field_entry WHERE entry_id = ANY($1::uuid[])`, [ids.entries]);
    await query(`DELETE FROM project WHERE project_id = $1`, [ids.project]);
    await query(`DELETE FROM "session" WHERE sess->'user'->>'email' = $1`, [`lf-admin-${TAG}@example.org`]);
    await query(`DELETE FROM app_user WHERE user_id = $1`, [ids.admin]);
  });

  const get = (p) => request(app).get(p).set('Cookie', cookie);

  it('/admin/review: search, type and date filters narrow the list; the count says so', async () => {
    const both = (await get(`/admin/review?q=${TAG}`).expect(200)).text;
    expect(both).toContain('2 pending entries match');
    const one = (await get(`/admin/review?q=${TAG}&type=story`).expect(200)).text;
    expect(one).toContain('1 pending entry matches');
    expect(one).toContain(`/admin/review/${ids.entries[1]}`);
    expect(one).not.toContain(`/admin/review/${ids.entries[0]}`);
    const dated = (await get(`/admin/review?project=${ids.project}&to=2026-11-10`).expect(200)).text;
    expect(dated).toContain('1 pending entry matches');
    expect(dated).toContain(`/admin/review/${ids.entries[0]}`);
    // the tabs and the Clear button keep the right parts of the URL
    expect(one).toContain(`href="/admin/review?q=${TAG}&amp;type=story&amp;status=approved"`);
    expect(one).toContain('href="/admin/review?status=pending">Clear filters</a>');
  });

  it('/admin/review: nothing matches -> empty message; bad and injection-looking values are ignored and named', async () => {
    const none = (await get(`/admin/review?q=${TAG}-nothing`).expect(200)).text;
    expect(none).toContain('No pending entries match these filters.');
    const bad = await get(`/admin/review?q=${TAG}&type=${encodeURIComponent("visit' OR 1=1 --")}&from=2026-13-01`).expect(200);
    expect(bad.text).toContain('Ignored: Entry type: Choose from the list. Entry date from: Enter a date as YYYY-MM-DD.');
    expect(bad.text).toContain('2 pending entries match');
    const sneaky = await get(`/admin/review?q=${encodeURIComponent("'; DROP TABLE field_entry; --")}`).expect(200);
    expect(sneaky.text).toContain('No pending entries match these filters.');
    expect((await query(`SELECT count(*)::int AS n FROM field_entry WHERE entry_id = ANY($1::uuid[])`, [ids.entries])).rows[0].n).toBe(2);
  });

  it('/admin/projects: search by name, pillar and status filters', async () => {
    const hit = (await get(`/admin/projects?q=${TAG}`).expect(200)).text;
    expect(hit).toContain(`LF Clinic ${TAG}`);
    expect(hit).toContain('1 item matches');
    const withPillar = (await get(`/admin/projects?q=${TAG}&pillar=${ids.pillarSlug}&status=active`).expect(200)).text;
    expect(withPillar).toContain('1 item matches');
    const miss = (await get(`/admin/projects?q=${TAG}&status=funded`).expect(200)).text;
    expect(miss).toContain('Nothing matches these filters.');
    const bad = (await get('/admin/projects?status=deleted').expect(200)).text;
    expect(bad).toContain('Ignored: Status: Choose from the list.');
  });
});
