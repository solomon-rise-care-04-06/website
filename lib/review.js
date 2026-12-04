// Review queue logic for /admin/review (plan §5). Owner: Michael.
//
// The route (routes/admin-field.js) only parses forms and renders pages;
// every query and transaction lives here so the tests can see exactly what
// Approve / Reject / Edit do to the database.
//
// The contract with Heidi's side (plan §0):
//   * Approve sets review_status='approved' + reviewed_at; the public views
//     read that live, so the public numbers change with no extra step.
//   * Approve inserts ai_job rows (entry_summary, and supporter_email when the
//     project has supporters who get updates) IN THE SAME TRANSACTION. Her
//     runner picks them up. No AI is called from here.
//   * Every action writes an audit_log row.
//
// An entry is about a project OR a business (schema CHECK
// entry_project_or_business). A business entry has project_id NULL, so its
// project is always found through the business:
//   COALESCE(e.project_id, b.project_id)
const { z } = require('zod');
const { pool, query } = require('../db/pool');
const { distanceKm } = require('./alerts');
const { flagSummary } = require('./alert-labels');
const { buildWhere } = require('./list-filters');
const { entrySnapshot, runEntryAlertsForSnapshot, todayIn, TZ } = require('./sync');

const PAGE_SIZE = 50;
const STATUSES = ['pending', 'approved', 'rejected'];

// The place an entry is about, its project, and where to measure GPS from.
// Used by the list and the detail page so both name places the same way.
const PLACE_SQL = `
  LEFT JOIN business b ON b.business_id = e.business_id
  JOIN project p ON p.project_id = COALESCE(e.project_id, b.project_id)`;
const PLACE_COLUMNS = `
  CASE WHEN b.business_id IS NULL THEN p.name ELSE b.name || ' (' || p.name || ')' END AS place,
  COALESCE(e.project_id, b.project_id) AS place_project_id,
  -- A business entry is measured from the business; a project entry from the
  -- project (same rule as the entry_gps_far alert in lib/alerts.js).
  CASE WHEN b.business_id IS NULL THEN p.latitude  ELSE b.latitude  END::float AS place_lat,
  CASE WHEN b.business_id IS NULL THEN p.longitude ELSE b.longitude END::float AS place_lon`;

// Open alerts about this entry. lib/alerts.js writes entry-level rules with
// entity_type 'field_entry' (entity_id = entry_id) and photo rules with
// entity_type 'photo' (entity_id = photo_id). The seed (and Heidi's dashboard
// jobs) also write 'sync_conflict' alerts keyed by conflict_id, and
// review_queue_stale on 'field_entry'. All of them show up as chips.
const OPEN_ALERTS_SQL = `
  COALESCE((
    SELECT json_agg(json_build_object('rule_key', r.rule_key, 'severity', r.severity, 'message', a.message)
                    ORDER BY r.severity, a.created_at)
      FROM alert a JOIN alert_rule r ON r.rule_id = a.rule_id
     WHERE a.resolved_at IS NULL
       AND (   (a.entity_type = 'field_entry' AND a.entity_id = e.entry_id::text)
            OR (a.entity_type = 'photo' AND a.entity_id IN (SELECT ph.photo_id::text FROM photo ph WHERE ph.entry_id = e.entry_id))
            OR (a.entity_type = 'sync_conflict' AND a.entity_id IN (
                  SELECT sc.conflict_id::text FROM sync_conflict sc
                   WHERE sc.entry_id = e.entry_id OR sc.other_entry_id = e.entry_id)))
  ), '[]') AS alerts`;

// A conflict blocks the entry whichever side of it the entry is on:
// same_entry uses entry_id; same_business_month links two entries, and the
// second one is other_entry_id.
const OPEN_CONFLICT_SQL = `
  EXISTS (SELECT 1 FROM sync_conflict sc
           WHERE sc.resolved_at IS NULL
             AND (sc.entry_id = e.entry_id OR sc.other_entry_id = e.entry_id)) AS has_open_conflict,
  (SELECT sc.conflict_id FROM sync_conflict sc
    WHERE sc.resolved_at IS NULL AND (sc.entry_id = e.entry_id OR sc.other_entry_id = e.entry_id)
    ORDER BY sc.conflict_id LIMIT 1) AS open_conflict_id`;

// GPS distance for the list and detail page. null km + a reason when there's
// nothing honest to show.
function gpsDistance(row) {
  if (row.location_source === 'project_default') return { km: null, label: 'no GPS' };
  if (row.latitude == null || row.longitude == null) return { km: null, label: 'no GPS' };
  if (row.place_lat == null || row.place_lon == null) return { km: null, label: 'place has no location' };
  const km = distanceKm(row.latitude, row.longitude, row.place_lat, row.place_lon);
  return { km, label: `${km < 10 ? km.toFixed(1) : Math.round(km)} km` };
}

// ---------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------
// Search and filters for the list (lib/list-filters.js). The status tabs
// stay the status filter. Pillar is the business's pillar for a business
// entry, else the project's; project matches a project's own entries and
// its businesses' entries.
const LIST_FILTERS = Object.freeze({
  q: { kind: 'search', label: 'Search place or note', columns: ['p.name', 'b.name', 'e.note'] },
  project: { kind: 'id', label: 'Project', column: 'p.project_id' },
  pillar: { kind: 'slug', label: 'Pillar', column: '(SELECT pl.slug FROM pillar pl WHERE pl.pillar_id = COALESCE(b.pillar_id, p.pillar_id))' },
  type: { kind: 'enum', label: 'Entry type', column: 'e.entry_type', values: ['visit', 'people_served', 'business_metrics', 'story'] },
  from: { kind: 'date', label: 'Entry date from', column: 'e.entry_date', op: '>=' },
  to: { kind: 'date', label: 'Entry date to', column: 'e.entry_date', op: '<=' },
});

// Choices for the project and pillar filters.
async function listFilterOptions() {
  const [projects, pillars] = await Promise.all([
    query(`SELECT project_id, name FROM project ORDER BY name`),
    query(`SELECT slug, name FROM pillar ORDER BY sort_order, name`),
  ]);
  return { projects: projects.rows, pillars: pillars.rows };
}

async function listEntries({ status = 'pending', page = 1, filters = {} } = {}) {
  if (!STATUSES.includes(status)) status = 'pending';
  page = Number.isInteger(page) && page > 0 ? page : 1;
  const params = [status];
  const { clauses } = buildWhere(LIST_FILTERS, filters, params);
  const where = ['e.review_status = $1', ...clauses].join(' AND ');
  const n = params.length;

  // Pending: oldest first (the plan's queue order: whoever waited longest).
  // Approved / rejected: most recently reviewed first, which is what someone
  // checking "what did we just do" wants.
  const order = status === 'pending' ? 'e.recorded_at ASC, e.entry_id' : 'e.reviewed_at DESC NULLS LAST, e.entry_id';

  // LIMIT one more than a page so we know whether there's a next page
  // without a second COUNT query.
  const { rows } = await query(
    `SELECT e.entry_id, e.entry_type, e.recorded_at, e.synced_at, e.reviewed_at, e.review_note,
            e.location_source, e.latitude::float AS latitude, e.longitude::float AS longitude,
            u.full_name AS agent,
            ${PLACE_COLUMNS},
            ph.photo_count, ph.photos_uploading,
            ${OPEN_ALERTS_SQL},
            ${OPEN_CONFLICT_SQL}
       FROM field_entry e
       ${PLACE_SQL}
       JOIN app_user u ON u.user_id = e.recorded_by
       LEFT JOIN LATERAL (
         SELECT COUNT(*)::int AS photo_count,
                COUNT(*) FILTER (WHERE x.upload_status <> 'uploaded')::int AS photos_uploading
           FROM photo x WHERE x.entry_id = e.entry_id
       ) ph ON true
      WHERE ${where}
      ORDER BY ${order}
      LIMIT $${n + 1} OFFSET $${n + 2}`,
    [...params, PAGE_SIZE + 1, (page - 1) * PAGE_SIZE]
  );

  // Tab counts (and the results count) use the same filters.
  const countParams = [];
  const { clauses: countClauses } = buildWhere(LIST_FILTERS, filters, countParams);
  const { rows: countRows } = await query(
    `SELECT e.review_status, COUNT(*)::int AS n
       FROM field_entry e
       ${PLACE_SQL}
      ${countClauses.length ? `WHERE ${countClauses.join(' AND ')}` : ''}
      GROUP BY e.review_status`,
    countParams
  );
  const counts = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  for (const r of countRows) counts[r.review_status] = r.n;

  return {
    status,
    page,
    hasNext: rows.length > PAGE_SIZE,
    counts,
    total: counts[status],
    rows: rows.slice(0, PAGE_SIZE).map((r) => ({ ...r, gps: gpsDistance(r), flags: flagSummary(r.alerts, r.has_open_conflict) })),
  };
}

// ---------------------------------------------------------------------------
// Detail
// ---------------------------------------------------------------------------
async function getEntryDetail(entryId) {
  const { rows: [entry] } = await query(
    `SELECT e.entry_id, e.entry_type, to_char(e.entry_date, 'YYYY-MM-DD') AS entry_date, e.people_served,
            e.latitude::float AS latitude, e.longitude::float AS longitude, e.gps_accuracy_m::float AS gps_accuracy_m,
            e.location_source, e.note, e.recorded_at, e.synced_at, e.review_status, e.review_note,
            e.reviewed_at, e.feature_in_newsletter, e.version, e.updated_at, e.project_id, e.business_id,
            u.full_name AS agent, rv.full_name AS reviewer, ub.full_name AS updated_by_name,
            ${PLACE_COLUMNS},
            ${OPEN_ALERTS_SQL},
            ${OPEN_CONFLICT_SQL}
       FROM field_entry e
       ${PLACE_SQL}
       JOIN app_user u ON u.user_id = e.recorded_by
       LEFT JOIN app_user rv ON rv.user_id = e.reviewed_by
       LEFT JOIN app_user ub ON ub.user_id = e.updated_by
      WHERE e.entry_id = $1`,
    [entryId]
  );
  if (!entry) return null;
  entry.gps = gpsDistance(entry);
  entry.flags = flagSummary(entry.alerts, entry.has_open_conflict);

  const { rows: [metrics] } = await query(
    `SELECT to_char(reporting_month, 'YYYY-MM') AS reporting_month, employee_count, hours_worked::float AS hours_worked,
            revenue_sbd::float AS revenue_sbd, cogs_sbd::float AS cogs_sbd, wages_sbd::float AS wages_sbd,
            other_costs_sbd::float AS other_costs_sbd, roadblocks
       FROM business_metric WHERE entry_id = $1`,
    [entryId]
  );

  const { rows: [story] } = await query(
    `SELECT s.story_id, s.title, s.body, s.language,
            COALESCE((SELECT json_agg(json_build_object(
                        'person_name', c.person_name, 'is_minor', c.is_minor, 'guardian_name', c.guardian_name,
                        'allow_website', c.allow_website, 'allow_newsletter', c.allow_newsletter,
                        'withdrawn_at', c.withdrawn_at) ORDER BY c.person_name)
                        FROM story_consent sc JOIN consent_record c ON c.consent_id = sc.consent_id
                       WHERE sc.story_id = s.story_id), '[]') AS consents
       FROM story s WHERE s.entry_id = $1 ORDER BY s.created_at LIMIT 1`,
    [entryId]
  );

  const { rows: photos } = await query(
    `SELECT ph.photo_id, ph.alt_text, ph.has_people, ph.upload_status, ph.is_withdrawn, ph.width_px, ph.height_px,
            COALESCE((SELECT json_agg(json_build_object(
                        'person_name', c.person_name, 'is_minor', c.is_minor, 'guardian_name', c.guardian_name,
                        'allow_website', c.allow_website, 'allow_newsletter', c.allow_newsletter,
                        'withdrawn_at', c.withdrawn_at) ORDER BY c.person_name)
                        FROM photo_consent pc JOIN consent_record c ON c.consent_id = pc.consent_id
                       WHERE pc.photo_id = ph.photo_id), '[]') AS consents
       FROM photo ph WHERE ph.entry_id = $1 ORDER BY ph.created_at, ph.photo_id`,
    [entryId]
  );

  return { entry, metrics: metrics || null, story: story || null, photos };
}

// ---------------------------------------------------------------------------
// Shared transaction helpers
// ---------------------------------------------------------------------------
async function withTransaction(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// FOR UPDATE OF e: lock only the entry row (Postgres can't lock the nullable
// side of a LEFT JOIN, and we don't want to lock the business anyway). Two
// approves fired at once queue up here; the second one sees 'approved'.
async function lockEntry(client, entryId) {
  const { rows: [row] } = await client.query(
    `SELECT e.entry_id, e.review_status, e.version, COALESCE(e.project_id, b.project_id) AS project_id
       FROM field_entry e LEFT JOIN business b ON b.business_id = e.business_id
      WHERE e.entry_id = $1
        FOR UPDATE OF e`,
    [entryId]
  );
  return row || null;
}

async function hasOpenConflict(client, entryId) {
  const { rows: [row] } = await client.query(
    `SELECT 1 FROM sync_conflict
      WHERE resolved_at IS NULL AND (entry_id = $1 OR other_entry_id = $1) LIMIT 1`,
    [entryId]
  );
  return Boolean(row);
}

async function audit(client, { userId, action, entryId, details, ip }) {
  await client.query(
    `INSERT INTO audit_log (user_id, action, table_name, record_id, details, ip_address)
     VALUES ($1, $2, 'field_entry', $3, $4, $5)`,
    [userId, action, entryId, details, ip || null]
  );
}

// Once an entry has been reviewed it's no longer "waiting too long".
async function resolveStaleAlerts(client, entryId, userId) {
  await client.query(
    `UPDATE alert a SET resolved_at = now(), resolved_by = $2
       FROM alert_rule r
      WHERE a.rule_id = r.rule_id AND r.rule_key = 'review_queue_stale'
        AND a.entity_type = 'field_entry' AND a.entity_id = $1 AND a.resolved_at IS NULL`,
    [entryId, userId]
  );
}

// ---------------------------------------------------------------------------
// Approve (plan §5, one transaction)
// Returns { result: 'approved' | 'already' | 'conflict' | 'not_found', ... }
// ---------------------------------------------------------------------------
async function approveEntry({ entryId, userId, featureInNewsletter, ip }) {
  return withTransaction(async (client) => {
    const cur = await lockEntry(client, entryId);
    if (!cur) return { result: 'not_found' };
    // A double click (or two reviewers at once): the second request waited on
    // the row lock above and now sees the first one's answer. Nothing changes.
    if (cur.review_status !== 'pending') return { result: 'already', review_status: cur.review_status };
    if (await hasOpenConflict(client, entryId)) return { result: 'conflict' };

    await client.query(
      `UPDATE field_entry
          SET review_status = 'approved', reviewed_by = $2, reviewed_at = now(),
              feature_in_newsletter = $3, updated_at = now()
        WHERE entry_id = $1`,
      [entryId, userId, Boolean(featureInNewsletter)]
    );

    // The ai_job contract with Heidi's runner. ON CONFLICT matches the partial
    // unique index ai_job_open_entry_idx, so even if this code ran twice for
    // one entry there would still be one open job of each type.
    const jobs = await client.query(
      `INSERT INTO ai_job (job_type, entry_id, requested_by)
       SELECT j.job_type, $1::uuid, $2
         FROM (VALUES ('entry_summary', true),
                      ('supporter_email', EXISTS (SELECT 1 FROM project_supporter ps
                                                   WHERE ps.project_id = $3 AND ps.receives_updates))) AS j(job_type, wanted)
        WHERE j.wanted
       ON CONFLICT (job_type, entry_id) WHERE status IN ('queued', 'running') AND entry_id IS NOT NULL
       DO NOTHING
       RETURNING job_type`,
      [entryId, userId, cur.project_id]
    );

    await resolveStaleAlerts(client, entryId, userId);
    await audit(client, {
      userId, action: 'approve', entryId, ip,
      details: { feature_in_newsletter: Boolean(featureInNewsletter), ai_jobs: jobs.rows.map((r) => r.job_type) },
    });
    return { result: 'approved', ai_jobs: jobs.rows.map((r) => r.job_type) };
  });
}

// ---------------------------------------------------------------------------
// Reject: a note the agent will read on the phone is required (1-300 chars,
// the size of field_entry.review_note).
// ---------------------------------------------------------------------------
const RejectNote = z.string().trim().min(1, 'Write a note so the field agent knows what to fix.')
  .max(300, 'Keep the note under 300 characters.');

async function rejectEntry({ entryId, userId, note, ip }) {
  const parsed = RejectNote.safeParse(typeof note === 'string' ? note : '');
  if (!parsed.success) return { result: 'invalid', error: parsed.error.issues[0].message };

  return withTransaction(async (client) => {
    const cur = await lockEntry(client, entryId);
    if (!cur) return { result: 'not_found' };
    if (cur.review_status !== 'pending') return { result: 'already', review_status: cur.review_status };

    await client.query(
      `UPDATE field_entry
          SET review_status = 'rejected', review_note = $3, reviewed_by = $2, reviewed_at = now(), updated_at = now()
        WHERE entry_id = $1`,
      [entryId, userId, parsed.data]
    );
    await resolveStaleAlerts(client, entryId, userId);
    await audit(client, { userId, action: 'reject', entryId, ip, details: { review_note: parsed.data } });
    return { result: 'rejected' };
  });
}

// ---------------------------------------------------------------------------
// Edit (editor/admin): entry_date, people_served, note and the metric numbers.
//
// Optimistic locking: the form carries the version it was opened at, and the
// UPDATE only matches that version. If anyone (a phone sync, another
// reviewer) changed the entry meanwhile, 0 rows update and the reviewer is
// told instead of silently overwriting. A successful edit bumps the version,
// so a phone that edits from the OLD version becomes a same_entry conflict at
// its next sync (lib/sync.js), never a silent overwrite of the reviewer.
// ---------------------------------------------------------------------------
const blankToNull = (v) => (typeof v === 'string' && v.trim() === '' ? null : v);
const optNumber = (schema) => z.preprocess((v) => {
  v = blankToNull(v);
  return v == null ? null : Number(v);
}, schema.nullable());
const money = optNumber(z.number().finite().nonnegative().max(9_999_999_999));

const EditForm = z.object({
  version: z.coerce.number().int().positive(),
  entry_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Enter a date.'),
  people_served: optNumber(z.number().int('Whole people only.').nonnegative().max(1_000_000)),
  note: z.preprocess(blankToNull, z.string().max(4000, 'Keep the note under 4,000 characters.').nullable()),
  employee_count: optNumber(z.number().int('Whole people only.').nonnegative().max(32767)),
  hours_worked: optNumber(z.number().finite().nonnegative().max(999999)),
  revenue_sbd: money,
  cogs_sbd: money,
  wages_sbd: money,
  other_costs_sbd: money,
});

const ENTRY_FIELDS = ['entry_date', 'people_served', 'note'];
const METRIC_FIELDS = ['employee_count', 'hours_worked', 'revenue_sbd', 'cogs_sbd', 'wages_sbd', 'other_costs_sbd'];

async function editEntry({ entryId, userId, form, ip }) {
  const parsed = EditForm.safeParse(form || {});
  if (!parsed.success) {
    const errors = {};
    for (const i of parsed.error.issues) errors[i.path[0]] ??= i.message;
    return { result: 'invalid', errors };
  }
  const f = parsed.data;
  if (f.entry_date > todayIn(TZ)) return { result: 'invalid', errors: { entry_date: 'The date can’t be in the future.' } };

  return withTransaction(async (client) => {
    const before = await entrySnapshot(client, entryId);
    if (!before) return { result: 'not_found' };
    // Only pending entries are edited here. An approved entry is public and
    // locked (the phone can't change it either); a rejected one is the
    // agent's to fix and resubmit.
    if (before.review_status !== 'pending') return { result: 'not_pending', review_status: before.review_status };
    if (before.entry_type === 'people_served' && f.people_served == null) {
      return { result: 'invalid', errors: { people_served: 'People served is required for this entry type.' } };
    }

    const upd = await client.query(
      `UPDATE field_entry
          SET entry_date = $3, people_served = $4, note = $5,
              version = version + 1, updated_by = $6, updated_at = now()
        WHERE entry_id = $1 AND version = $2
        RETURNING version`,
      [entryId, f.version, f.entry_date, f.people_served, f.note, userId]
    );
    if (upd.rowCount === 0) return { result: 'stale' };

    if (before.metrics) {
      await client.query(
        `UPDATE business_metric
            SET employee_count = $2, hours_worked = $3, revenue_sbd = $4, cogs_sbd = $5, wages_sbd = $6, other_costs_sbd = $7
          WHERE entry_id = $1`,
        [entryId, f.employee_count, f.hours_worked, f.revenue_sbd, f.cogs_sbd, f.wages_sbd, f.other_costs_sbd]
      );
    }

    // old/new for just the fields that changed.
    const oldVals = {};
    const newVals = {};
    for (const k of ENTRY_FIELDS) {
      if (before[k] !== f[k]) { oldVals[k] = before[k]; newVals[k] = f[k]; }
    }
    if (before.metrics) {
      for (const k of METRIC_FIELDS) {
        if (before.metrics[k] !== f[k]) { oldVals[k] = before.metrics[k]; newVals[k] = f[k]; }
      }
    }

    // A corrected revenue figure can open or close a revenue_spike alert, so
    // the entry alerts run again on the saved values (same code as sync).
    await runEntryAlertsForSnapshot(client, await entrySnapshot(client, entryId));

    await audit(client, {
      userId, action: 'edit', entryId, ip,
      details: { from_version: f.version, to_version: upd.rows[0].version, old: oldVals, new: newVals },
    });
    return { result: 'saved', version: upd.rows[0].version };
  });
}

module.exports = {
  listEntries, listFilterOptions, getEntryDetail, approveEntry, rejectEntry, editEntry, gpsDistance,
  PAGE_SIZE, STATUSES, METRIC_FIELDS, LIST_FILTERS,
};
