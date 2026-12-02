// POST /field/api/sync: every row of the plan §3.3 table, the business ->
// project rule, consents/questions/sync_log, the four entry alerts, and the
// shared payload_sha256 canonicalizer (phone hash == server hash).
import crypto from 'crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb } from './helpers/db.js';
import app from '../app.js';
import poolModule from '../db/pool.js';
import { canonicalJson, payloadSha256 } from '../public/field/js/canonical.js';
import { toWireEntry, toWireEntryWithHash, toWireConsent } from '../public/field/js/payload.js';
import syncModule from '../lib/sync.js';

const { pool, query } = poolModule;
const PASSWORD = process.env.FIELD_STUB_PASSWORD;
const uuid = () => crypto.randomUUID();

// ---------------------------------------------------------------------------
// Shared canonicalizer: pure, no DB needed.
// ---------------------------------------------------------------------------
describe('payload_sha256 canonicalizer (shared by phone and server)', () => {
  it('sorts keys at every level and drops base_version and phone-only fields', () => {
    const a = { b: 1, a: { d: [3, { z: 1, y: 2 }], c: null }, base_version: 4, sync_state: 'local', blob: {} };
    expect(canonicalJson(a)).toBe('{"a":{"c":null,"d":[3,{"y":2,"z":1}]},"b":1}');
  });

  it('keeps numbers exactly as entered (no rounding) and keeps array order', () => {
    expect(canonicalJson({ r: 5200.5, c: 0.1 + 0.2, n: [2, 1] })).toBe('{"c":0.30000000000000004,"n":[2,1],"r":5200.5}');
  });

  it('treats a missing key and an undefined value the same, but not null', () => {
    expect(canonicalJson({ a: 1, b: undefined })).toBe(canonicalJson({ a: 1 }));
    expect(canonicalJson({ a: 1, b: null })).not.toBe(canonicalJson({ a: 1 }));
  });

  it('a changed base_version (a retry) gives the same hash; a changed value does not', async () => {
    const e = { entry_id: uuid(), base_version: 0, note: 'x' };
    expect(await payloadSha256({ ...e, base_version: 3 })).toBe(await payloadSha256(e));
    expect(await payloadSha256({ ...e, note: 'y' })).not.toBe(await payloadSha256(e));
  });

  it('phone code path and server code path produce the identical hash', async () => {
    // A phone IndexedDB record, with all its phone-only fields and blobs.
    const photoId = uuid();
    const consentId = uuid();
    const entryRecord = {
      entry_id: uuid(), user_id: 1, entry_type: 'business_metrics', project_id: null, business_id: 2,
      entry_date: '2026-11-28', people_served: null, latitude: -9.43191, longitude: 159.955612,
      gps_accuracy_m: 12.5, location_source: 'gps', note: 'Good month ✓ — Pijin: “Hem i gud”', recorded_at: '2026-11-28T22:01:02.123Z',
      metrics: { reporting_month: '2026-11-01', employee_count: 6, hours_worked: 240.5, revenue_sbd: 5200.75,
        cogs_sbd: 2100, wages_sbd: 1500, other_costs_sbd: 0, roadblocks: null },
      story: null, photo_ids: [photoId], base_version: 2, sync_state: 'local',
      server_status: { status: 'rejected', note: 'fix' }, updated_local_at: '2026-11-28T22:05:00Z',
    };
    const photoRecord = {
      photo_id: photoId, entry_id: entryRecord.entry_id, user_id: 1, blob: new Blob(['x']), thumb: new Blob(['y']),
      width_px: 1600, height_px: 1200, file_bytes: 312000, sha256: 'a'.repeat(64), has_people: true,
      alt_text: 'Baker at the oven', consent_ids: [consentId], upload_state: 'waiting', attempts: 0,
    };

    // Phone path: the sync engine's own builder + hash.
    const phoneWire = await toWireEntryWithHash(entryRecord, [photoRecord]);

    // Server path: what arrives over HTTP (a JSON round trip), validated by
    // the server's zod schema, hashed by the server.
    const arrived = JSON.parse(JSON.stringify({ entries: [phoneWire] })).entries[0];
    const parsed = syncModule.EntrySchema.parse(arrived);
    const serverHash = await payloadSha256(parsed);

    expect(serverHash).toBe(phoneWire.payload_sha256);
    expect(serverHash).toMatch(/^[0-9a-f]{64}$/);
    // And the wire format leaks nothing phone-only.
    expect(Object.keys(toWireEntry(entryRecord, [photoRecord]))).not.toContain('sync_state');
  });
});

// ---------------------------------------------------------------------------
// The sync rules, against the test DB.
// ---------------------------------------------------------------------------
describeDb('POST /field/api/sync', () => {
  let agent, other, ids;
  const deviceId = uuid();

  const signIn = async (email) => {
    const res = await request(app).post('/field/api/login').send({ email, password: PASSWORD, code: '000000', device_id: uuid() });
    expect(res.status).toBe(200);
    return res.body.token;
  };
  const sync = (token, body) => request(app).post('/field/api/sync').set('Authorization', `Bearer ${token}`).send({ device_id: deviceId, ...body });

  // A valid wire entry, built through the PHONE's own builder so these tests
  // exercise the real payload shape.
  const makeEntry = async (overrides = {}, photos = []) => {
    const rec = {
      entry_id: uuid(), entry_type: 'visit', project_id: ids.school, business_id: null, entry_date: '2026-11-20',
      people_served: 12, latitude: -9.4319, longitude: 159.9556, gps_accuracy_m: 10, location_source: 'gps',
      note: 'Reading circle', recorded_at: '2026-11-20T01:00:00.000Z', metrics: null, story: null,
      photo_ids: photos.map((p) => p.photo_id), base_version: 0,
      // Like the phone: a business entry sends project_id: null, unless a
      // test deliberately sends both.
      ...(overrides.business_id && !('project_id' in overrides) ? { project_id: null } : {}),
      ...overrides,
    };
    return toWireEntryWithHash(rec, photos);
  };
  const makePhoto = (o = {}) => ({
    photo_id: uuid(), width_px: 1600, height_px: 1200, file_bytes: 300000,
    sha256: crypto.randomBytes(32).toString('hex'), has_people: false, alt_text: 'Children reading', consent_ids: [], ...o,
  });
  const metrics = (o = {}) => ({ reporting_month: '2026-10-01', employee_count: 4, hours_worked: 100, revenue_sbd: 1000,
    cogs_sbd: 400, wages_sbd: 300, other_costs_sbd: 50, roadblocks: null, ...o });
  const rowCount = async (sql, p) => (await query(sql, p)).rows[0].n;

  beforeAll(async () => {
    agent = { token: await signIn('agent@example.org') };
    other = { token: await signIn('editor@example.org') };
    const r = await query(`SELECT (SELECT project_id FROM project WHERE slug='test-school-literacy') AS school,
                                  (SELECT project_id FROM project WHERE slug='test-market-vendors') AS vendors,
                                  (SELECT business_id FROM business WHERE slug='test-bakery') AS bakery,
                                  (SELECT business_id FROM business WHERE slug='test-sewing-group') AS sewing,
                                  (SELECT user_id FROM app_user WHERE email='agent@example.org') AS agent_id`);
    ids = r.rows[0];
  });
  afterAll(async () => { await pool.end(); });

  it('accepted: a new batch inserts 10 entries, version 1, pending, with a sync_log row', async () => {
    const batch = [];
    for (let i = 0; i < 10; i++) batch.push(await makeEntry({ note: `Visit ${i}` }, [makePhoto()]));
    const res = await sync(agent.token, { entries: batch });
    expect(res.status).toBe(200);
    expect(res.body.results.map((r) => r.status)).toEqual(Array(10).fill('accepted'));
    expect(res.body.results.every((r) => r.version === 1 && r.review_status === 'pending')).toBe(true);
    const n = await rowCount(`SELECT COUNT(*)::int AS n FROM field_entry WHERE entry_id = ANY($1)`, [batch.map((e) => e.entry_id)]);
    expect(n).toBe(10);
    const photos = await query(`SELECT upload_status FROM photo WHERE entry_id = ANY($1)`, [batch.map((e) => e.entry_id)]);
    expect(photos.rows.map((p) => p.upload_status)).toEqual(Array(10).fill('pending'));
    const log = await query(`SELECT * FROM sync_log WHERE sync_id = $1`, [res.body.sync_id]);
    expect(log.rows[0]).toMatchObject({ entries_received: 10, entries_new: 10, entries_duplicate: 0, entries_updated: 0 });
    expect(log.rows[0].finished_at).not.toBeNull();

    // duplicate: the same batch again (a retry after a lost response).
    const again = await sync(agent.token, { entries: batch });
    expect(again.body.results.map((r) => r.status)).toEqual(Array(10).fill('duplicate'));
    const log2 = await query(`SELECT * FROM sync_log WHERE sync_id = $1`, [again.body.sync_id]);
    expect(log2.rows[0]).toMatchObject({ entries_received: 10, entries_new: 0, entries_duplicate: 10 });
    expect(await rowCount(`SELECT COUNT(*)::int AS n FROM field_entry WHERE entry_id = ANY($1)`, [batch.map((e) => e.entry_id)])).toBe(10);
  });

  it('duplicate even when the retry carries a newer base_version', async () => {
    const e = await makeEntry();
    await sync(agent.token, { entries: [e] });
    const res = await sync(agent.token, { entries: [{ ...e, base_version: 1 }] });
    expect(res.body.results[0].status).toBe('duplicate');
  });

  it('forbidden: another agent cannot touch my entry', async () => {
    const e = await makeEntry();
    await sync(agent.token, { entries: [e] });
    const res = await sync(other.token, { entries: [{ ...e, note: 'hijack', base_version: 1 }] });
    expect(res.body.results[0]).toMatchObject({ entry_id: e.entry_id, status: 'forbidden' });
    const row = await query(`SELECT note FROM field_entry WHERE entry_id = $1`, [e.entry_id]);
    expect(row.rows[0].note).toBe('Reading circle');
  });

  it('updated: an edit with the right base_version overwrites, version+1, back to pending', async () => {
    const e = await makeEntry();
    await sync(agent.token, { entries: [e] });
    await query(`UPDATE field_entry SET review_status = 'rejected', review_note = 'Add the count' WHERE entry_id = $1`, [e.entry_id]);
    const fixed = await makeEntry({ entry_id: e.entry_id, note: 'Reading circle, 12 kids', base_version: 1 });
    const res = await sync(agent.token, { entries: [fixed] });
    expect(res.body.results[0]).toMatchObject({ status: 'updated', version: 2, review_status: 'pending' });
    const row = (await query(`SELECT note, version, review_status, review_note FROM field_entry WHERE entry_id = $1`, [e.entry_id])).rows[0];
    expect(row).toEqual({ note: 'Reading circle, 12 kids', version: 2, review_status: 'pending', review_note: null });
    const log = await query(`SELECT entries_updated FROM sync_log WHERE sync_id = $1`, [res.body.sync_id]);
    expect(log.rows[0].entries_updated).toBe(1);
  });

  it('conflict: a stale base_version stores both copies and leaves the original unchanged', async () => {
    const e = await makeEntry();
    await sync(agent.token, { entries: [e] });
    // A reviewer edits it on the server meanwhile.
    await query(`UPDATE field_entry SET note = 'Reviewer fixed typo', version = 2 WHERE entry_id = $1`, [e.entry_id]);
    const stale = await makeEntry({ entry_id: e.entry_id, note: 'Agent edit', base_version: 1 });
    const res = await sync(agent.token, { entries: [stale] });
    expect(res.body.results[0]).toMatchObject({ status: 'conflict', conflict: true });
    const row = (await query(`SELECT note, version FROM field_entry WHERE entry_id = $1`, [e.entry_id])).rows[0];
    expect(row).toEqual({ note: 'Reviewer fixed typo', version: 2 });
    const c = (await query(`SELECT * FROM sync_conflict WHERE entry_id = $1`, [e.entry_id])).rows;
    expect(c).toHaveLength(1);
    expect(c[0].conflict_type).toBe('same_entry');
    expect(c[0].server_version.note).toBe('Reviewer fixed typo');
    expect(c[0].incoming_version.note).toBe('Agent edit');
    expect(c[0].incoming_from).toBe(ids.agent_id);
    // Sending the same stale edit again doesn't add a second conflict row.
    await sync(agent.token, { entries: [stale] });
    expect(await rowCount(`SELECT COUNT(*)::int AS n FROM sync_conflict WHERE entry_id = $1`, [e.entry_id])).toBe(1);
  });

  it('locked: an approved entry is never changed, and the server copy comes back', async () => {
    const e = await makeEntry();
    await sync(agent.token, { entries: [e] });
    await query(`UPDATE field_entry SET review_status = 'approved' WHERE entry_id = $1`, [e.entry_id]);
    const res = await sync(agent.token, { entries: [await makeEntry({ entry_id: e.entry_id, note: 'late edit', base_version: 1 })] });
    expect(res.body.results[0]).toMatchObject({ status: 'locked', review_status: 'approved' });
    expect(res.body.results[0].server_copy.note).toBe('Reading circle');
    expect((await query(`SELECT note FROM field_entry WHERE entry_id = $1`, [e.entry_id])).rows[0].note).toBe('Reading circle');
  });

  it('a business entry stores business_id only (project_id NULL); its project is read through the business', async () => {
    const e = await makeEntry({ entry_type: 'business_metrics', business_id: ids.bakery,
      people_served: null, metrics: metrics({ reporting_month: '2026-06-01' }) });
    expect(e.project_id).toBeNull(); // what the phone sends
    const res = await sync(agent.token, { entries: [e] });
    expect(res.body.results[0].status).toBe('accepted');
    const row = (await query(
      `SELECT e.project_id, e.business_id, COALESCE(e.project_id, b.project_id) AS effective_project
         FROM field_entry e LEFT JOIN business b ON b.business_id = e.business_id WHERE e.entry_id = $1`,
      [e.entry_id])).rows[0];
    expect(row).toEqual({ project_id: null, business_id: ids.bakery, effective_project: ids.vendors });
  });

  it('exactly one place per entry: both, neither, or metrics without a business are invalid (batch still saves)', async () => {
    const good = await makeEntry();
    const both = await makeEntry({ project_id: ids.school, business_id: ids.bakery });
    const neither = await makeEntry({ project_id: null, business_id: null });
    const metricsNoBiz = await makeEntry({ entry_type: 'business_metrics', people_served: null, metrics: metrics() });
    const res = await sync(agent.token, { entries: [both, good, neither, metricsNoBiz] });
    expect(res.status).toBe(200);
    expect(res.body.results.map((r) => r.status)).toEqual(['invalid', 'accepted', 'invalid', 'invalid']);
    expect(res.body.results[0].errors[0].field).toBe('project_id');
    expect(res.body.results[3].errors.map((x) => x.field)).toContain('business_id');
    const n = await rowCount(`SELECT COUNT(*)::int AS n FROM field_entry WHERE entry_id = ANY($1)`,
      [[both, neither, metricsNoBiz].map((x) => x.entry_id)]);
    expect(n).toBe(0);
  });

  it('a business entry retried after a lost response is still "duplicate" (project_id: null hashes the same)', async () => {
    const e = await makeEntry({ business_id: ids.sewing, note: 'Sewing group visit' });
    expect((await sync(agent.token, { entries: [e] })).body.results[0].status).toBe('accepted');
    // The phone never heard back, so it re-sends; it now carries the
    // version the bootstrap told it about.
    const retry = { ...e, base_version: 1 };
    const res = await sync(agent.token, { entries: [retry] });
    expect(res.body.results[0]).toMatchObject({ status: 'duplicate', version: 1 });
    // And the stored hash is exactly the phone's hash.
    const stored = (await query(`SELECT payload_sha256 FROM field_entry WHERE entry_id = $1`, [e.entry_id])).rows[0].payload_sha256;
    expect(stored).toBe(e.payload_sha256);
  });

  it('same_business_month: saves the entry, adds a conflict pointing at the other one', async () => {
    const first = await makeEntry({ entry_type: 'business_metrics', business_id: ids.sewing, people_served: null, metrics: metrics({ reporting_month: '2026-09-01' }) });
    const second = await makeEntry({ entry_type: 'business_metrics', business_id: ids.sewing, people_served: null, metrics: metrics({ reporting_month: '2026-09-01', revenue_sbd: 1100 }) });
    expect((await sync(agent.token, { entries: [first] })).body.results[0]).toMatchObject({ status: 'accepted', conflict: false });
    const res = await sync(agent.token, { entries: [second] });
    expect(res.body.results[0]).toMatchObject({ status: 'accepted', conflict: true });
    const c = (await query(`SELECT conflict_type, other_entry_id FROM sync_conflict WHERE entry_id = $1`, [second.entry_id])).rows;
    expect(c).toEqual([{ conflict_type: 'same_business_month', other_entry_id: first.entry_id }]);
    expect((await query(`SELECT conflicts_created FROM sync_log WHERE sync_id = $1`, [res.body.sync_id])).rows[0].conflicts_created).toBe(1);
    // A rejected entry doesn't count as "the other one".
    const third = await makeEntry({ entry_type: 'business_metrics', business_id: ids.sewing, people_served: null, metrics: metrics({ reporting_month: '2026-08-01' }) });
    await sync(agent.token, { entries: [third] });
    await query(`UPDATE field_entry SET review_status = 'rejected' WHERE entry_id = $1`, [third.entry_id]);
    const fourth = await makeEntry({ entry_type: 'business_metrics', business_id: ids.sewing, people_served: null, metrics: metrics({ reporting_month: '2026-08-01' }) });
    expect((await sync(agent.token, { entries: [fourth] })).body.results[0]).toMatchObject({ status: 'accepted', conflict: false });
  });

  it('invalid: one bad entry is reported and the rest of the batch still saves', async () => {
    const good = await makeEntry();
    const future = await makeEntry({ entry_date: '2099-01-01' });
    const negative = { ...(await makeEntry()), people_served: -3 };
    const res = await sync(agent.token, { entries: [good, future, negative] });
    expect(res.body.results.map((r) => r.status)).toEqual(['accepted', 'invalid', 'invalid']);
    expect(res.body.results[1].errors[0].field).toBe('entry_date');
    expect(res.body.results[2].errors[0].field).toBe('people_served');
  });

  it('rejects a whole batch over 25 entries, and needs a token', async () => {
    const many = Array.from({ length: 26 }, () => ({}));
    expect((await sync(agent.token, { entries: many })).status).toBe(400);
    expect((await request(app).post('/field/api/sync').send({ device_id: deviceId, entries: [] })).status).toBe(401);
  });

  it('consents: inserted once (ON CONFLICT DO NOTHING) and linked to photos and stories', async () => {
    const consent = toWireConsent({ consent_id: uuid(), person_name: 'Mere Tagini', method: 'verbal', is_minor: false,
      allow_website: true, allow_newsletter: false, given_at: '2026-11-20T01:00:00.000Z', user_id: 1, synced: false });
    const photo = makePhoto({ has_people: true, consent_ids: [consent.consent_id] });
    const story = { story_id: uuid(), title: 'A new oven', body: 'Mere bought an oven.', language: 'en', consent_ids: [consent.consent_id] };
    const e = await makeEntry({ entry_type: 'story', story }, [photo]);
    const res = await sync(agent.token, { consents: [consent], entries: [e] });
    expect(res.body.results[0].status).toBe('accepted');
    expect(res.body.consents.saved).toEqual([consent.consent_id]);
    // Re-sent with a changed flag: the server copy is NOT overwritten.
    await sync(agent.token, { consents: [{ ...consent, allow_website: false }], entries: [] });
    const c = (await query(`SELECT allow_website, recorded_by FROM consent_record WHERE consent_id = $1`, [consent.consent_id])).rows[0];
    expect(c).toEqual({ allow_website: true, recorded_by: ids.agent_id });
    expect(await rowCount(`SELECT COUNT(*)::int AS n FROM photo_consent WHERE photo_id = $1`, [photo.photo_id])).toBe(1);
    expect(await rowCount(`SELECT COUNT(*)::int AS n FROM story_consent WHERE story_id = $1`, [story.story_id])).toBe(1);
    // A minor with no guardian is refused.
    const minor = { ...consent, consent_id: uuid(), is_minor: true, guardian_name: null };
    expect((await sync(agent.token, { consents: [minor] })).body.consents.invalid).toHaveLength(1);
  });

  it('an entry pointing at an unknown consent is invalid (and nothing half-saves)', async () => {
    const e = await makeEntry({}, [makePhoto({ has_people: true, consent_ids: [uuid()] })]);
    const res = await sync(agent.token, { entries: [e] });
    expect(res.body.results[0].status).toBe('invalid');
    expect(await rowCount(`SELECT COUNT(*)::int AS n FROM field_entry WHERE entry_id = $1`, [e.entry_id])).toBe(0);
  });

  it('coach questions are stored once (a re-send never changes the text) and answered in the same sync', async () => {
    const q = { question_id: uuid(), question_text: 'How do I price bread?', lang: 'en', business_id: ids.bakery, asked_at: '2026-11-20T01:00:00.000Z' };
    await sync(agent.token, { questions: [q] });
    await sync(agent.token, { questions: [{ ...q, question_text: 'changed' }] });
    const rows = (await query(`SELECT question_text, answer_text IS NOT NULL AS answered, asked_by FROM coach_question WHERE question_id = $1`, [q.question_id])).rows;
    // Phase 5: the fake AI driver answers it inside /sync (test/coach.test.js covers the details).
    expect(rows).toEqual([{ question_text: 'How do I price bread?', answered: true, asked_by: ids.agent_id }]);
  });

  it('runs the four entry alerts (and never stacks duplicates)', async () => {
    const alertsFor = async (entityId) => (await query(
      `SELECT r.rule_key FROM alert a JOIN alert_rule r USING (rule_id) WHERE a.entity_id = $1 AND a.resolved_at IS NULL ORDER BY 1`,
      [String(entityId)])).rows.map((r) => r.rule_key);

    // GPS 50+ km from the school (Honiara).
    const far = await makeEntry({ latitude: -9.0, longitude: 160.4 });
    await sync(agent.token, { entries: [far] });
    expect(await alertsFor(far.entry_id)).toEqual(['entry_gps_far']);

    // Revenue more than 3x the previous month for the bakery.
    const oct = await makeEntry({ entry_type: 'business_metrics', business_id: ids.bakery, people_served: null, latitude: null, longitude: null, location_source: 'project_default', metrics: metrics({ reporting_month: '2026-04-01', revenue_sbd: 1000 }) });
    const nov = await makeEntry({ entry_type: 'business_metrics', business_id: ids.bakery, people_served: null, latitude: null, longitude: null, location_source: 'project_default', metrics: metrics({ reporting_month: '2026-05-01', revenue_sbd: 3500 }) });
    await sync(agent.token, { entries: [oct, nov] });
    expect(await alertsFor(nov.entry_id)).toEqual(['revenue_spike']);
    expect(await alertsFor(oct.entry_id)).toEqual([]);

    // Same photo bytes on two entries, and people with no consent.
    const sha = crypto.randomBytes(32).toString('hex');
    const a = await makeEntry({}, [makePhoto({ sha256: sha })]);
    const p = makePhoto({ sha256: sha, has_people: true, consent_ids: [] });
    const b = await makeEntry({}, [p]);
    await sync(agent.token, { entries: [a, b] });
    expect(await alertsFor(p.photo_id)).toEqual(['duplicate_photo', 'photo_missing_consent']);

    // Re-syncing the same entry (duplicate) doesn't add more alerts.
    await sync(agent.token, { entries: [b] });
    expect(await alertsFor(p.photo_id)).toEqual(['duplicate_photo', 'photo_missing_consent']);
  });
});
