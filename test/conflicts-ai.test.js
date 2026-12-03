// The pure parts of /admin/conflicts (lib/conflicts.js): how values are
// shown when a snapshot is missing fields, the summary line, the hints, and
// exactly what the AI merge suggestion sends and how its reply is checked.
// Plus migration 002 (ai_call_log.feature gets 'conflict_merge').
import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import pg from 'pg';
import { describeDb } from './helpers/db.js';
import conflicts from '../lib/conflicts.js';

const { compare, describeConflict, display, summaryLine, computeHints, buildConflictPrompt, parseSuggestion } = conflicts;
const ROOT = path.join(__dirname, '..');

const snap = (o = {}) => ({
  entry_id: 'e1', entry_type: 'people_served', project_id: 1, business_id: null, entry_date: '2026-11-20',
  people_served: 175, latitude: -9.433, longitude: 159.95, gps_accuracy_m: 12, location_source: 'gps',
  note: 'Tank 3 installed.', recorded_at: '2026-11-20T02:00:00.000Z', recorded_by: 5, review_status: 'pending',
  review_note: null, version: 2, payload_sha256: 'aa', metrics: null, story: null, photos: [], ...o,
});

describe('comparing two copies', () => {
  it('a field one copy lacks is "Not recorded in this copy", never a dash, and never counted as matching or differing', () => {
    const rows = compare('same_entry', { people_served: 175, version: 2 }, { people_served: 180, version: 1 });
    const byKey = Object.fromEntries(rows.map((r) => [r.key, r]));
    expect(byKey.people_served.state).toBe('differs');
    expect(byKey.note.state).toBe('missing');
    expect(display('text', byKey.note.left).text).toBe('Not recorded in this copy');
    expect(display('text', null).text).toBe('Empty');
    expect(summaryLine(rows)).toBe('1 field differs: People served (175 vs 180). 3 fields can’t be compared because one copy doesn’t have them: Entry date, Note and Location.');
  });

  it('never says "0 fields differ" when values are missing', () => {
    const rows = compare('same_entry', { version: 2 }, { version: 1 });
    const line = summaryLine(rows);
    expect(line).not.toMatch(/\b0 fields?\b/);
    expect(line).toBe('No differences in the fields both copies have. 4 fields can’t be compared because one copy doesn’t have them: Entry date, People served, Note and Location.');
  });

  it('a same_business_month pair always compares the metrics, even when the left snapshot has none', () => {
    const right = snap({ entry_type: 'business_metrics', metrics: { reporting_month: '2026-08-01', employee_count: 4, hours_worked: 520,
      revenue_sbd: 7600, cogs_sbd: 3100, wages_sbd: 2800, other_costs_sbd: 400, roadblocks: null } });
    const keys = compare('same_business_month', { note: 'x' }, right).map((r) => r.key);
    expect(keys).toEqual(expect.arrayContaining(['employee_count', 'hours_worked', 'revenue_sbd', 'cogs_sbd', 'wages_sbd', 'other_costs_sbd', 'roadblocks']));
    expect(keys).not.toContain('reporting_month');
    // ...and same_entry keeps the old rule: the left copy's type decides.
    expect(compare('same_entry', snap(), right).map((r) => r.key)).not.toContain('revenue_sbd');
  });

  it('formats dates, SBD, locations and long text for people', () => {
    expect(display('date', '2026-09-10').text).toBe('10 Sept 2026');
    expect(display('sbd', 7450).text).toBe('SBD 7,450');
    expect(display('location', { latitude: -9.4, longitude: 159.9, gps_accuracy_m: 12, location_source: 'gps' }).text).toBe('GPS, ±12 m');
    expect(display('location', { latitude: null, longitude: null, gps_accuracy_m: null, location_source: 'project_default' }).text).toBe('No GPS (the place’s own location)');
    const long = display('text', 'word '.repeat(60).trim());
    expect(long.text.length).toBeLessThanOrEqual(161);
    expect(long.text.endsWith('…')).toBe(true);
    expect(long.full).toBe('word '.repeat(60).trim());
    const rows = compare('same_entry', snap(), snap({ latitude: -9.4345, longitude: 159.9508, gps_accuracy_m: 30 }));
    expect(rows.find((r) => r.key === 'location').state).toBe('differs');
    expect(summaryLine(rows)).toBe('1 field differs: Location (0.2 km apart).');
  });

  it('entry links come from sync_conflict, not from the snapshots', () => {
    const d = describeConflict({
      conflict: { conflict_id: 9, conflict_type: 'same_business_month', entry_id: 'B-ID', other_entry_id: 'A-ID', resolved_at: new Date(), resolution: 'kept_incoming' },
      meta: { place: 'Shop (Village)', business_name: 'Shop', left_agent: 'X', right_agent: 'Y' },
      left: { revenue_sbd: 7450 }, right: { revenue_sbd: 7600 },
      kept: { side: 'right', fields: {} },
    });
    expect(d.sides.left.entry.entryId).toBe('A-ID');
    expect(d.sides.right.entry.entryId).toBe('B-ID');
    expect(d.title).toBe('Two reports for Shop');
    expect(d.summary).not.toMatch(/\b0 fields?\b/);
  });
});

describe('hints (no AI)', () => {
  it('says which copy is newer, a reviewer edit, the distance, and empty versus filled', () => {
    const left = snap({ note: null });
    const right = { ...snap({ people_served: 180, note: 'Filled in', latitude: -9.4345, longitude: 159.9508, gps_accuracy_m: 300, recorded_at: '2026-11-21T05:30:00.000Z' }), base_version: 1 };
    const rows = compare('same_entry', left, right);
    const hints = computeHints({ type: 'same_entry', left, right, rows,
      sides: { left: { recordedAt: left.recorded_at }, right: { recordedAt: right.recorded_at } }, staffEdited: { left: true } });
    expect(hints).toEqual([
      'B was recorded later (A 20 Nov 2026, 1:00 pm, B 21 Nov 2026, 4:30 pm).',
      'B was edited from version 1, so it doesn’t include the changes in version 2 on the server.',
      'A reviewer edited the server copy (A) in the admin pages.',
      'The locations are 0.2 km apart (±12 m / ±300 m), within the accuracy of the readings.',
      'B’s GPS reading is rough (±300 m).',
      'Note is empty in A and filled in B.',
    ]);
  });
});

describe('buildConflictPrompt: exactly what the AI gets', () => {
  const PHOTO = '0f0e0d0c-1111-4222-8333-444455556666';
  const left = snap({
    note: 'Grace Tuhaika counted 175 at the Gwaunaru tank. Call 749 1234.',
    story: { story_id: 's1', title: 'Water for Mere', body: 'Mere Kana walks less now. She says thank you to everyone.', language: 'en', consent_ids: ['c1'] },
    photos: [{ photo_id: PHOTO, has_people: true, alt_text: 'Mere Kana at the tank' }],
  });
  const right = {
    ...snap({ people_served: 180, latitude: -9.4345, longitude: 159.9508, gps_accuracy_m: 30, note: 'Grace Tuhaika: 180 people use Tank 3.',
      recorded_at: '2026-11-21T05:30:00.000Z',
      story: { story_id: 's1', title: 'Water for Mere', body: 'Mere Kana walks less now.', language: 'en', consent_ids: ['c1'] },
      photos: [{ photo_id: PHOTO, has_people: true, alt_text: 'Mere Kana at the tank' }] }),
    base_version: 1,
  };
  const rows = compare('same_entry', left, right);
  const built = buildConflictPrompt({
    type: 'same_entry', entryType: 'people_served', rows,
    sides: { left: { recordedAt: left.recorded_at, syncedAt: '2026-11-20T03:00:00.000Z' }, right: { recordedAt: right.recorded_at, syncedAt: '2026-11-21T06:00:00.000Z' } },
    hints: ['B was recorded later (A 20 Nov 2026, 1:00 pm, B 21 Nov 2026, 4:30 pm).', 'The locations are 0.2 km apart (±12 m / ±30 m), further apart than the readings’ accuracy.'],
    scrubLists: { names: ['Grace Tuhaika', 'Mere Kana'], businesses: ['Auki Sewing Co-op'] },
  });

  it('is exactly this text', () => {
    expect(built.prompt).toBe([
      'Two copies of the same field entry (people-served count) disagree. Staff must choose, for each differing field, which copy\'s value to keep.',
      '',
      'Copy A: the copy already on the server. Sent by Agent A. Recorded 20 Nov 2026, 1:00 pm, synced 20 Nov 2026, 2:00 pm (Honiara time).',
      'Copy B: the copy a phone sent later. Sent by Agent B. Recorded 21 Nov 2026, 4:30 pm, synced 21 Nov 2026, 5:00 pm (Honiara time).',
      '',
      'Fields that differ:',
      '- people_served (People served): A = 175 | B = 180',
      '- note (Note): A = "[name] counted 175 at the Gwaunaru tank. Call [phone]." | B = "[name]: 180 people use Tank 3."',
      '- location (Location): A = GPS, ±12 m | B = GPS, ±30 m',
      '- body (Story text): story text differs, A is 11 words, B is 5 words',
      '',
      'Facts the app worked out:',
      '- B was recorded later (A 20 Nov 2026, 1:00 pm, B 21 Nov 2026, 4:30 pm).',
      '- The locations are 0.2 km apart (±12 m / ±30 m), further apart than the readings’ accuracy.',
      '',
      'Reply with JSON only, no other text: {"summary": "2 or 3 short plain sentences for staff", "picks": {"<field key>": "A" or "B"}} with one pick for each field that differs.',
    ].join('\n'));
  });

  it('never contains names, coordinates, story bodies, photo ids or consent ids', () => {
    const all = built.system + built.prompt;
    for (const banned of ['Grace', 'Tuhaika', 'Mere', 'Kana', '749 1234', '-9.43', '159.95', 'walks less', 'thank you', PHOTO, 'c1"', 'Auki']) {
      expect(all).not.toContain(banned);
    }
  });
});

describe('parseSuggestion', () => {
  const opts = { type: 'same_entry', differingKeys: ['people_served', 'note'] };
  it('keeps a valid summary and picks, and ignores picks for fields that do not differ', () => {
    expect(parseSuggestion('Here you go: {"summary": " Keep B.  It is newer. ", "picks": {"people_served": "B", "note": "a", "entry_date": "B", "x": "B"}}', opts))
      .toEqual({ summary: 'Keep B. It is newer.', picks: { people_served: 'right', note: 'left' }, keep: null });
  });
  it('ignores bad values and returns null for replies it cannot use', () => {
    expect(parseSuggestion('{"summary": "Ok", "picks": {"people_served": "both", "note": 1}}', opts)).toEqual({ summary: 'Ok', picks: {}, keep: null });
    for (const bad of ['', 'not json', '{"summary": 3}', '{"picks": {}}', '{"summary": ""}', '{broken', `{"summary": "${'x'.repeat(701)}"}`, '[1,2]']) {
      expect(parseSuggestion(bad, opts)).toBeNull();
    }
  });
  it('a pair gets a keep choice', () => {
    expect(parseSuggestion('{"summary":"B","keep":"B"}', { type: 'same_business_month', differingKeys: [] }).keep).toBe('right');
    expect(parseSuggestion('{"summary":"B","keep":"C"}', { type: 'same_business_month', differingKeys: [] }).keep).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Migration 002, on the test database, inside a transaction that is rolled
// back: put the OLD check back, show conflict_merge is refused, run the
// migration's statements, show it's accepted.
// ---------------------------------------------------------------------------
describeDb('migration 002_ai_conflict_merge.sql', () => {
  const file = fs.readFileSync(path.join(ROOT, 'db/migrations/002_ai_conflict_merge.sql'), 'utf8');
  const schema = fs.readFileSync(path.join(ROOT, 'db/srca-website-schema.sql'), 'utf8');

  it('is one transaction and lists the same features as db/srca-website-schema.sql', () => {
    expect(file).toMatch(/^BEGIN;$/m);
    expect(file).toMatch(/^COMMIT;$/m);
    const list = (text) => text.match(/feature[^;]*?CHECK \(feature IN \(([^)]*)\)/s)[1].replace(/\s+/g, ' ').trim();
    expect(list(file)).toBe(list(schema));
    expect(list(schema)).toContain("'conflict_merge'");
    // db:init never runs it.
    expect(fs.readFileSync(path.join(ROOT, 'scripts/init-db.js'), 'utf8')).not.toContain('migrations');
  });

  it('turns an old database into one that accepts conflict_merge, and can run twice', async () => {
    const client = new pg.Client({ connectionString: process.env.DATABASE_URL_TEST });
    await client.connect();
    const body = file.replace(/^--.*$/gm, '').replace(/^(BEGIN|COMMIT);$/gm, '');
    const insert = `INSERT INTO ai_call_log (feature, model_id, status) VALUES ('conflict_merge', 'm', 'ok')`;
    try {
      await client.query('BEGIN');
      // Rows other tests logged for conflict_merge would break the old CHECK
      // (all of this is rolled back).
      await client.query(`DELETE FROM ai_call_log WHERE feature = 'conflict_merge'`);
      await client.query(`ALTER TABLE ai_call_log DROP CONSTRAINT ai_call_log_feature_check`);
      await client.query(`ALTER TABLE ai_call_log ADD CONSTRAINT ai_call_log_feature_check CHECK (feature IN
        ('triage', 'draft_reply', 'entry_summary', 'supporter_email', 'weekly_digest', 'newsletter_draft', 'coach_answer'))`);
      await client.query('SAVEPOINT old');
      await expect(client.query(insert)).rejects.toThrow(/ai_call_log_feature_check/);
      await client.query('ROLLBACK TO SAVEPOINT old');
      await client.query(body);
      await client.query(body);
      await client.query(insert);
      await client.query('SAVEPOINT bad');
      await expect(client.query(`INSERT INTO ai_call_log (feature, model_id, status) VALUES ('nope', 'm', 'ok')`)).rejects.toThrow();
    } finally {
      await client.query('ROLLBACK');
      await client.end();
    }
  });
});
