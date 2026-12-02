// Server side of POST /field/api/sync (plan §3.3).
//
// One call = consents first (entries point at them), then each entry in its
// OWN transaction, then queued coach questions, then one sync_log row. A
// per-entry transaction means one bad entry can't roll back the other 24 in
// the batch, and the phone gets a result for every entry.
//
// The rules, checked in this order for each entry:
//   forbidden  -> the entry exists and belongs to another agent
//   accepted   -> new entry_id: insert everything, version 1, pending
//   duplicate  -> exists and payload_sha256 matches (a retry after a lost
//                 response): do nothing
//   locked     -> exists and approved: do nothing, send the server copy
//   updated    -> exists, version == base_version: overwrite, version+1,
//                 back to pending (a fix after rejection, or an edit)
//   conflict   -> exists, version != base_version (a reviewer changed it
//                 meanwhile): keep the server copy, store both in
//                 sync_conflict 'same_entry'
// After accepted/updated: if another non-rejected business_metrics entry has
// the same business + month, add a 'same_business_month' conflict (the
// entry is still saved; result gets conflict: true).
//
// An entry is about a project OR a business, never both (schema CHECK
// entry_project_or_business). A business entry stores project_id = NULL;
// its project and pillar are read through business.project_id whenever
// they're needed (COALESCE(e.project_id, b.project_id)), never copied.
const { z } = require('zod');
const { pool, query } = require('../db/pool');
const { runEntryAlerts, raise } = require('./alerts');
// The SAME file the phone uses (public/field/js/canonical.js), so both sides
// hash identically. Node 22 can require() an ES module.
const { payloadSha256 } = require('../public/field/js/canonical.js');

const MAX_ENTRIES = 25;
const TZ = 'Pacific/Guadalcanal'; // SRCA's clock for "is this date in the future"

// ---------------------------------------------------------------------------
// Validation (zod; Python equivalent: pydantic models). The batch envelope is
// checked loosely and each entry on its own, so one malformed entry comes
// back "invalid" instead of blocking the whole queue forever.
// ---------------------------------------------------------------------------
const uuid = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const money = z.number().finite().nonnegative().max(9_999_999_999).nullable();
const sha = z.string().regex(/^[0-9a-f]{64}$/);

const PhotoSchema = z.object({
  photo_id: uuid,
  has_people: z.boolean(),
  alt_text: z.string().max(250).nullable(),
  consent_ids: z.array(uuid).max(50),
  width_px: z.number().int().positive().max(10000),
  height_px: z.number().int().positive().max(10000),
  file_bytes: z.number().int().positive().max(5_000_000),
  sha256: sha,
});

const EntrySchema = z.object({
  entry_id: uuid,
  base_version: z.number().int().nonnegative(),
  payload_sha256: sha.optional(),
  entry_type: z.enum(['visit', 'people_served', 'business_metrics', 'story']),
  project_id: z.number().int().positive().nullable(),
  business_id: z.number().int().positive().nullable(),
  entry_date: isoDate,
  people_served: z.number().int().nonnegative().max(1_000_000).nullable(),
  latitude: z.number().min(-90).max(90).nullable(),
  longitude: z.number().min(-180).max(180).nullable(),
  gps_accuracy_m: z.number().nonnegative().max(99999).nullable(),
  location_source: z.enum(['gps', 'project_default']),
  note: z.string().max(4000).nullable(),
  recorded_at: z.string().datetime({ offset: true }),
  metrics: z.object({
    reporting_month: z.string().regex(/^\d{4}-\d{2}-01$/),
    employee_count: z.number().int().nonnegative().max(32767).nullable(),
    hours_worked: z.number().finite().nonnegative().max(999999).nullable(),
    revenue_sbd: money,
    cogs_sbd: money,
    wages_sbd: money,
    other_costs_sbd: money,
    roadblocks: z.string().max(2000).nullable(),
  }).nullable(),
  story: z.object({
    story_id: uuid,
    title: z.string().trim().min(1).max(120),
    body: z.string().trim().min(1).max(20000),
    language: z.enum(['en', 'pis']),
    consent_ids: z.array(uuid).max(50),
  }).nullable(),
  photos: z.array(PhotoSchema).max(5),
}).superRefine((e, ctx) => {
  const need = (cond, path, message) => { if (!cond) ctx.addIssue({ code: 'custom', path: [path], message }); };
  // Mirrors the two schema CHECKs, so a bad payload comes back as a
  // per-entry "invalid" instead of a database error.
  need((e.project_id === null) !== (e.business_id === null), 'project_id',
    'An entry is about exactly one place: a project or a business, not both or neither.');
  if (e.entry_type === 'people_served') need(e.people_served !== null, 'people_served', 'People served is required.');
  if (e.entry_type === 'business_metrics') {
    need(e.business_id, 'business_id', 'Business numbers need a business.');
    need(e.metrics, 'metrics', 'Business numbers are missing.');
  }
  if (e.entry_type === 'story') need(e.story, 'story', 'The story is missing.');
});

const ConsentSchema = z.object({
  consent_id: uuid,
  person_name: z.string().trim().min(1).max(100),
  method: z.enum(['verbal', 'signed_paper', 'thumbprint']),
  is_minor: z.boolean(),
  guardian_name: z.string().trim().max(100).nullable(),
  allow_website: z.boolean(),
  allow_newsletter: z.boolean(),
  given_at: z.string().datetime({ offset: true }),
});

const QuestionSchema = z.object({
  question_id: uuid,
  question_text: z.string().trim().min(1).max(2000),
  lang: z.enum(['en', 'pis']),
  business_id: z.number().int().positive().nullable(),
  asked_at: z.string().datetime({ offset: true }),
});

// Coach answer feedback from the phone (plan §4 screen 6): thumbs up/down
// writes coach_question.helpful; `seen` stamps seen_at the first time.
const QuestionUpdateSchema = z.object({
  question_id: uuid,
  helpful: z.boolean().nullable(),
  seen: z.boolean(),
});

const BatchSchema = z.object({
  device_id: uuid,
  consents: z.array(z.unknown()).max(200).default([]),
  entries: z.array(z.unknown()).max(MAX_ENTRIES).default([]),
  questions: z.array(z.unknown()).max(50).default([]),
  question_updates: z.array(z.unknown()).max(200).default([]),
});

// Today's date where SRCA works. Dates are compared as YYYY-MM-DD strings.
function todayIn(tz, now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

function issuesToErrors(error) {
  return error.issues.map((i) => ({ field: i.path.join('.') || null, message: i.message }));
}

// ---------------------------------------------------------------------------
// The full server copy of an entry, as JSON (used for 'locked' answers and
// both sides of a conflict).
// ---------------------------------------------------------------------------
async function entrySnapshot(client, entryId) {
  const { rows: [e] } = await client.query(
    `SELECT fe.entry_id, fe.entry_type, fe.project_id, fe.business_id, to_char(fe.entry_date, 'YYYY-MM-DD') AS entry_date,
            fe.people_served, fe.latitude::float AS latitude, fe.longitude::float AS longitude,
            fe.gps_accuracy_m::float AS gps_accuracy_m, fe.location_source, fe.note, fe.recorded_at,
            fe.recorded_by, fe.review_status, fe.review_note, fe.version, fe.payload_sha256,
            CASE WHEN bm.entry_id IS NULL THEN NULL ELSE json_build_object(
              'reporting_month', to_char(bm.reporting_month, 'YYYY-MM-DD'), 'employee_count', bm.employee_count,
              'hours_worked', bm.hours_worked::float, 'revenue_sbd', bm.revenue_sbd::float, 'cogs_sbd', bm.cogs_sbd::float,
              'wages_sbd', bm.wages_sbd::float, 'other_costs_sbd', bm.other_costs_sbd::float, 'roadblocks', bm.roadblocks) END AS metrics,
            (SELECT json_build_object('story_id', s.story_id, 'title', s.title, 'body', s.body, 'language', s.language,
                     'consent_ids', COALESCE((SELECT json_agg(sc.consent_id) FROM story_consent sc WHERE sc.story_id = s.story_id), '[]'))
               FROM story s WHERE s.entry_id = fe.entry_id ORDER BY s.created_at LIMIT 1) AS story,
            COALESCE((SELECT json_agg(json_build_object('photo_id', p.photo_id, 'has_people', p.has_people, 'alt_text', p.alt_text,
                     'width_px', p.width_px, 'height_px', p.height_px, 'file_bytes', p.file_bytes, 'sha256', p.sha256,
                     'upload_status', p.upload_status,
                     'consent_ids', COALESCE((SELECT json_agg(pc.consent_id) FROM photo_consent pc WHERE pc.photo_id = p.photo_id), '[]'))
                     ORDER BY p.created_at)
               FROM photo p WHERE p.entry_id = fe.entry_id), '[]') AS photos
       FROM field_entry fe LEFT JOIN business_metric bm ON bm.entry_id = fe.entry_id
      WHERE fe.entry_id = $1`,
    [entryId]
  );
  return e || null;
}

// ---------------------------------------------------------------------------
// Writing an entry's parts (shared by insert and update).
// ---------------------------------------------------------------------------
async function writeChildren(client, e) {
  // Business numbers: a 1:0..1 subtype table. Delete + insert keeps the
  // "type changed on an edit" case simple.
  await client.query(`DELETE FROM business_metric WHERE entry_id = $1`, [e.entry_id]);
  if (e.entry_type === 'business_metrics' && e.metrics) {
    const m = e.metrics;
    await client.query(
      `INSERT INTO business_metric (entry_id, reporting_month, employee_count, hours_worked, revenue_sbd,
                                    cogs_sbd, wages_sbd, other_costs_sbd, roadblocks)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [e.entry_id, m.reporting_month, m.employee_count, m.hours_worked, m.revenue_sbd,
        m.cogs_sbd, m.wages_sbd, m.other_costs_sbd, m.roadblocks]
    );
  }

  // Story: only drafts belong to the agent. A story an admin already
  // published is never deleted by a sync.
  const keepStoryId = e.entry_type === 'story' && e.story ? e.story.story_id : null;
  await client.query(
    `DELETE FROM story_consent WHERE story_id IN
       (SELECT story_id FROM story WHERE entry_id = $1 AND status = 'draft')`,
    [e.entry_id]
  );
  await client.query(
    `DELETE FROM story WHERE entry_id = $1 AND status = 'draft' AND story_id IS DISTINCT FROM $2`,
    [e.entry_id, keepStoryId]
  );
  if (keepStoryId) {
    const s = e.story;
    // WHERE entry_id = EXCLUDED.entry_id: a story_id that belongs to some
    // other entry is never taken over.
    const r = await client.query(
      `INSERT INTO story (story_id, entry_id, title, body, language)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (story_id) DO UPDATE SET title = EXCLUDED.title, body = EXCLUDED.body,
              language = EXCLUDED.language, updated_at = now()
        WHERE story.entry_id = EXCLUDED.entry_id AND story.status = 'draft'`,
      [s.story_id, e.entry_id, s.title, s.body, s.language]
    );
    if (r.rowCount === 1) {
      for (const cid of new Set(s.consent_ids)) {
        await client.query(`INSERT INTO story_consent (story_id, consent_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [s.story_id, cid]);
      }
    }
  }

  // Photos: the incoming list is the truth. Rows for photos the agent
  // removed go (photo_consent cascades); new ones start 'pending' until the
  // phone uploads and confirms them (§3.4).
  const ids = e.photos.map((p) => p.photo_id);
  await client.query(`DELETE FROM photo WHERE entry_id = $1 AND NOT (photo_id = ANY($2::uuid[]))`, [e.entry_id, ids]);
  for (const p of e.photos) {
    const r = await client.query(
      `INSERT INTO photo (photo_id, entry_id, width_px, height_px, sha256, has_people, file_bytes, alt_text)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (photo_id) DO UPDATE SET has_people = EXCLUDED.has_people, alt_text = EXCLUDED.alt_text
        WHERE photo.entry_id = EXCLUDED.entry_id`,
      [p.photo_id, e.entry_id, p.width_px, p.height_px, p.sha256, p.has_people, p.file_bytes, p.alt_text]
    );
    if (r.rowCount === 0) throw new SyncInvalid([{ field: 'photos', message: 'A photo id belongs to another entry.' }]);
    await client.query(`DELETE FROM photo_consent WHERE photo_id = $1`, [p.photo_id]);
    if (p.has_people) {
      for (const cid of new Set(p.consent_ids)) {
        await client.query(`INSERT INTO photo_consent (photo_id, consent_id) VALUES ($1, $2)`, [p.photo_id, cid]);
      }
    }
  }
}

class SyncInvalid extends Error {
  constructor(errors) { super('invalid entry'); this.errors = errors; }
}

// Red 'unresolved_conflict' alert (rule 4) on the conflict row itself, in
// the same transaction, so Heidi's dashboard shows it until someone resolves
// it in /admin/conflicts (which closes it, lib/conflicts.js).
async function raiseConflictAlert(client, conflictId, message) {
  await raise(client, 'unresolved_conflict', 'sync_conflict', conflictId, message);
}

// After a save: another non-rejected entry for the same business + month?
// Store a 'same_business_month' conflict (once per pair while it's open).
// Returns { conflict, created } so sync_log only counts new rows.
async function checkSameBusinessMonth(client, e, userId) {
  const none = { conflict: false, created: false };
  if (e.entry_type !== 'business_metrics' || !e.business_id || !e.metrics) return none;
  const { rows: [other] } = await client.query(
    `SELECT fe.entry_id FROM field_entry fe JOIN business_metric bm ON bm.entry_id = fe.entry_id
      WHERE fe.business_id = $1 AND bm.reporting_month = $2 AND fe.entry_id <> $3
        AND fe.review_status <> 'rejected'
      ORDER BY fe.recorded_at LIMIT 1`,
    [e.business_id, e.metrics.reporting_month, e.entry_id]
  );
  if (!other) return none;
  const { rows: [open] } = await client.query(
    `SELECT 1 FROM sync_conflict WHERE conflict_type = 'same_business_month' AND resolved_at IS NULL
        AND entry_id = $1 AND other_entry_id = $2`,
    [e.entry_id, other.entry_id]
  );
  if (open) return { conflict: true, created: false };
  const { rows: [c] } = await client.query(
    `INSERT INTO sync_conflict (conflict_type, entry_id, other_entry_id, server_version, incoming_version, incoming_from)
     VALUES ('same_business_month', $1, $2, $3, $4, $5) RETURNING conflict_id`,
    [e.entry_id, other.entry_id, await entrySnapshot(client, other.entry_id), await entrySnapshot(client, e.entry_id), userId]
  );
  await raiseConflictAlert(client, c.conflict_id, 'Two entries report the same business and month; an admin needs to keep one.');
  return { conflict: true, created: true };
}

// ---------------------------------------------------------------------------
// One entry, one transaction. Returns the per-entry result for the phone.
// ---------------------------------------------------------------------------
async function syncEntry({ raw, user, sessionId, today }) {
  const parsed = EntrySchema.safeParse(raw);
  const entryId = typeof raw?.entry_id === 'string' ? raw.entry_id : null;
  if (!parsed.success) return { entry_id: entryId, status: 'invalid', errors: issuesToErrors(parsed.error) };
  const e = parsed.data;
  if (e.entry_date > today) return { entry_id: e.entry_id, status: 'invalid', errors: [{ field: 'entry_date', message: 'The date can’t be in the future.' }] };
  if (e.metrics && e.metrics.reporting_month > `${today.slice(0, 7)}-01`) {
    return { entry_id: e.entry_id, status: 'invalid', errors: [{ field: 'metrics.reporting_month', message: 'The month can’t be in the future.' }] };
  }

  // Hash exactly what the phone sent (project_id: null included, as on the
  // phone). The phone's own payload_sha256 is not trusted: the server always
  // recomputes it with the shared canonicalizer.
  const hash = await payloadSha256(e);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // FOR UPDATE: two phones (or a phone and a reviewer) can't change this
    // row at the same moment; the second one waits for the first to commit.
    const { rows: [cur] } = await client.query(
      `SELECT recorded_by, version, review_status, payload_sha256 FROM field_entry WHERE entry_id = $1 FOR UPDATE`,
      [e.entry_id]
    );

    // Rule 1 comes first: another agent's entry is refused before anything
    // else is looked at.
    if (cur && cur.recorded_by !== user.user_id) {
      await client.query('ROLLBACK');
      return { entry_id: e.entry_id, status: 'forbidden' };
    }

    // The place must still exist (a clear message instead of a bare FK error).
    if (e.business_id) {
      const { rows: [biz] } = await client.query(`SELECT 1 FROM business WHERE business_id = $1`, [e.business_id]);
      if (!biz) throw new SyncInvalid([{ field: 'business_id', message: 'That business no longer exists.' }]);
    } else {
      const { rows: [proj] } = await client.query(`SELECT 1 FROM project WHERE project_id = $1`, [e.project_id]);
      if (!proj) throw new SyncInvalid([{ field: 'project_id', message: 'That project no longer exists.' }]);
    }

    let result;
    if (!cur) {
      await client.query(
        `INSERT INTO field_entry (entry_id, project_id, business_id, session_id, entry_type, entry_date, people_served,
                                  latitude, longitude, location_source, gps_accuracy_m, note, recorded_by, recorded_at,
                                  version, payload_sha256)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, 1, $15)`,
        [e.entry_id, e.project_id, e.business_id, sessionId, e.entry_type, e.entry_date, e.people_served,
          e.latitude, e.longitude, e.location_source, e.gps_accuracy_m, e.note, user.user_id, e.recorded_at, hash]
      );
      await writeChildren(client, e);
      await runEntryAlerts(client, { entry: e, photos: e.photos, isUpdate: false });
      const bm = await checkSameBusinessMonth(client, e, user.user_id);
      result = { status: 'accepted', version: 1, review_status: 'pending', conflict: bm.conflict, conflict_created: bm.created };
    } else if (cur.payload_sha256 === hash) {
      result = { status: 'duplicate', version: cur.version, review_status: cur.review_status };
    } else if (cur.review_status === 'approved') {
      result = { status: 'locked', version: cur.version, review_status: 'approved', server_copy: await entrySnapshot(client, e.entry_id) };
    } else if (cur.version === e.base_version) {
      await client.query(
        `UPDATE field_entry SET project_id = $2, business_id = $3, session_id = $4, entry_type = $5, entry_date = $6,
                people_served = $7, latitude = $8, longitude = $9, location_source = $10, gps_accuracy_m = $11,
                note = $12, recorded_at = $13, payload_sha256 = $14, version = version + 1,
                review_status = 'pending', review_note = NULL, reviewed_by = NULL, reviewed_at = NULL,
                updated_by = $15, updated_at = now(), synced_at = now()
          WHERE entry_id = $1`,
        [e.entry_id, e.project_id, e.business_id, sessionId, e.entry_type, e.entry_date, e.people_served,
          e.latitude, e.longitude, e.location_source, e.gps_accuracy_m, e.note, e.recorded_at, hash, user.user_id]
      );
      await writeChildren(client, e);
      await runEntryAlerts(client, { entry: e, photos: e.photos, isUpdate: true });
      const bm = await checkSameBusinessMonth(client, e, user.user_id);
      result = { status: 'updated', version: cur.version + 1, review_status: 'pending', conflict: bm.conflict, conflict_created: bm.created };
    } else {
      // Someone changed it since this phone last saw it. Keep the server
      // copy; an admin picks in /admin/conflicts (Phase 4). A retry of the
      // same stale edit doesn't add a second conflict row.
      const incoming = { ...e, payload_sha256: hash };
      const { rows: [open] } = await client.query(
        `SELECT 1 FROM sync_conflict WHERE conflict_type = 'same_entry' AND entry_id = $1 AND resolved_at IS NULL
            AND incoming_version->>'payload_sha256' = $2`,
        [e.entry_id, hash]
      );
      let created = false;
      if (!open) {
        const { rows: [c] } = await client.query(
          `INSERT INTO sync_conflict (conflict_type, entry_id, server_version, incoming_version, incoming_from)
           VALUES ('same_entry', $1, $2, $3, $4) RETURNING conflict_id`,
          [e.entry_id, await entrySnapshot(client, e.entry_id), incoming, user.user_id]
        );
        await raiseConflictAlert(client, c.conflict_id, 'Two versions of one entry; an admin needs to choose.');
        created = true;
      }
      result = { status: 'conflict', version: cur.version, review_status: cur.review_status, conflict: true, conflict_created: created };
    }

    await client.query('COMMIT');
    return { entry_id: e.entry_id, ...result };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err instanceof SyncInvalid) return { entry_id: e.entry_id, status: 'invalid', errors: err.errors };
    // 23503 = foreign key: a consent id the server has never seen.
    if (err.code === '23503') return { entry_id: e.entry_id, status: 'invalid', errors: [{ field: null, message: 'A linked consent or place is missing. Sync again.' }] };
    // 23505 = two syncs inserted the same new entry at once. The other one
    // won; running again turns this into "duplicate" or "conflict".
    if (err.code === '23505' && !raw.__retried) return syncEntry({ raw: { ...raw, __retried: true }, user, sessionId, today });
    throw err;
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------------------
// The whole call.
// ---------------------------------------------------------------------------
async function processSync({ body, user, sessionId, now = new Date() }) {
  const envelope = BatchSchema.safeParse(body);
  if (!envelope.success) {
    const err = new Error('Bad sync batch');
    err.status = 400;
    err.fields = issuesToErrors(envelope.error);
    throw err;
  }
  const { consents, entries, questions, question_updates: questionUpdates } = envelope.data;
  const today = todayIn(TZ, now);

  const { rows: [log] } = await query(
    `INSERT INTO sync_log (session_id, entries_received) VALUES ($1, $2) RETURNING sync_id`,
    [sessionId, entries.length]
  );

  // 1. Consents. ON CONFLICT DO NOTHING: the phone never edits a consent,
  //    and only an admin can withdraw one, so a re-send must not overwrite.
  const consentResult = { saved: [], invalid: [] };
  for (const raw of consents) {
    const c = ConsentSchema.safeParse(raw);
    if (!c.success || (c.data.is_minor && !c.data.guardian_name)) {
      consentResult.invalid.push({ consent_id: raw?.consent_id ?? null, errors: c.success ? [{ field: 'guardian_name', message: 'A child needs a guardian.' }] : issuesToErrors(c.error) });
      continue;
    }
    const v = c.data;
    await query(
      `INSERT INTO consent_record (consent_id, person_name, is_minor, guardian_name, method, allow_website,
                                   allow_newsletter, given_at, recorded_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (consent_id) DO NOTHING`,
      [v.consent_id, v.person_name, v.is_minor, v.guardian_name, v.method, v.allow_website, v.allow_newsletter, v.given_at, user.user_id]
    );
    consentResult.saved.push(v.consent_id);
  }

  // 2. Entries, one transaction each.
  const results = [];
  for (const raw of entries) results.push(await syncEntry({ raw, user, sessionId, today }));

  // 3. Coach questions: stored here; answered by lib/coach.js right after
  //    this returns (routes/field-api.js), inside the same request.
  const questionResult = { saved: [], invalid: [] };
  for (const raw of questions) {
    const q = QuestionSchema.safeParse(raw);
    if (!q.success) { questionResult.invalid.push({ question_id: raw?.question_id ?? null }); continue; }
    const v = q.data;
    // A business that no longer exists becomes NULL instead of failing.
    await query(
      `INSERT INTO coach_question (question_id, asked_by, business_id, lang, question_text, asked_at)
       VALUES ($1, $2, (SELECT business_id FROM business WHERE business_id = $3), $4, $5, $6)
       ON CONFLICT (question_id) DO NOTHING`,
      [v.question_id, user.user_id, v.business_id, v.lang, v.question_text, v.asked_at]
    );
    questionResult.saved.push(v.question_id);
  }

  // 4. Feedback on answers. Only the asker's own questions (asked_by), so a
  //    phone can't rate someone else's. Unknown ids just don't match.
  questionResult.updated = [];
  for (const raw of questionUpdates) {
    const u = QuestionUpdateSchema.safeParse(raw);
    if (!u.success) continue;
    const { rowCount } = await query(
      `UPDATE coach_question
          SET helpful = $2,
              seen_at = CASE WHEN $3 THEN COALESCE(seen_at, now()) ELSE seen_at END
        WHERE question_id = $1 AND asked_by = $4`,
      [u.data.question_id, u.data.helpful, u.data.seen, user.user_id]
    );
    if (rowCount) questionResult.updated.push(u.data.question_id);
  }

  const count = (s) => results.filter((r) => r.status === s).length;
  const conflictsCreated = results.filter((r) => r.conflict_created).length;
  await query(
    `UPDATE sync_log SET finished_at = now(), entries_new = $2, entries_duplicate = $3, entries_updated = $4,
            conflicts_created = $5
      WHERE sync_id = $1`,
    [log.sync_id, count('accepted'), count('duplicate'), count('updated'), conflictsCreated]
  );

  // conflict_created is internal bookkeeping; the phone doesn't need it.
  return {
    sync_id: Number(log.sync_id),
    results: results.map(({ conflict_created, ...r }) => r), // eslint-disable-line no-unused-vars
    consents: consentResult,
    questions: questionResult,
  };
}

// Re-run the entry alerts on a saved entry (the shape entrySnapshot returns).
// Used by the review queue after a reviewer edits an entry's numbers.
async function runEntryAlertsForSnapshot(client, snap) {
  await runEntryAlerts(client, { entry: snap, photos: snap.photos, isUpdate: true });
}

module.exports = { processSync, syncEntry, entrySnapshot, checkSameBusinessMonth, runEntryAlertsForSnapshot, EntrySchema, MAX_ENTRIES, todayIn, TZ };
