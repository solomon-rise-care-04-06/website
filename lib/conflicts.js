// Conflict resolution for /admin/conflicts (plan §3.3, §5). Owner: Michael.
//
// lib/sync.js creates the sync_conflict rows; this file shows them and
// resolves them. The route (routes/admin-field.js) only parses forms.
//
// Which copy is "left" and which is "right" (the same in every view):
//   same_entry           left  = the entry as it is on the server now
//                        right = the copy the phone sent (incoming_version)
//   same_business_month  left  = other_entry_id, the entry already on the
//                                server when the second one arrived
//                        right = entry_id, the entry that arrived second
//
// Until someone resolves it, nothing moves: a same_entry conflict keeps the
// server copy (the phone's copy is only stored in sync_conflict), and a
// same_business_month pair stays pending with Approve refused for both.
//
// Resolving never approves anything: the entry goes back to the review queue.
const { pool, query } = require('../db/pool');
const { entrySnapshot, checkSameBusinessMonth, runEntryAlertsForSnapshot } = require('./sync');

const LOSER_NOTE = 'Replaced during conflict resolution.';

// ---------------------------------------------------------------------------
// The fields a reviewer can choose between. `group` says where the value
// lives. Location is one choice (lat, lng, accuracy and source together), so
// a merge can never pair one copy's latitude with the other's longitude.
// Place, entry type and photos are NOT choosable: they're shown, and the
// left copy's are kept (see notes in the detail view).
// ---------------------------------------------------------------------------
const pickLocation = (s) => ({
  latitude: s.latitude ?? null, longitude: s.longitude ?? null,
  gps_accuracy_m: s.gps_accuracy_m ?? null, location_source: s.location_source ?? null,
});
const FIELDS = [
  { key: 'entry_date', label: 'Entry date', group: 'entry', get: (s) => s.entry_date ?? null },
  { key: 'people_served', label: 'People served', group: 'entry', get: (s) => s.people_served ?? null },
  { key: 'note', label: 'Note', group: 'entry', get: (s) => s.note ?? null },
  { key: 'location', label: 'Location', group: 'entry', get: pickLocation },
  // Both entries of a same_business_month pair have the same month by
  // definition, so the month is only a choice for same_entry.
  { key: 'reporting_month', label: 'Reporting month', group: 'metrics', sameEntryOnly: true },
  { key: 'employee_count', label: 'Employees', group: 'metrics' },
  { key: 'hours_worked', label: 'Hours worked', group: 'metrics' },
  { key: 'revenue_sbd', label: 'Revenue (SBD)', group: 'metrics' },
  { key: 'cogs_sbd', label: 'Cost of goods (SBD)', group: 'metrics' },
  { key: 'wages_sbd', label: 'Wages (SBD)', group: 'metrics' },
  { key: 'other_costs_sbd', label: 'Other costs (SBD)', group: 'metrics' },
  { key: 'roadblocks', label: 'Roadblocks (internal only)', group: 'metrics' },
  { key: 'title', label: 'Story title', group: 'story' },
  { key: 'body', label: 'Story text', group: 'story' },
];
const valueOf = (f, s) => {
  if (f.get) return f.get(s);
  const part = s[f.group];
  return part ? part[f.key] ?? null : null;
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Fields that apply to this conflict. Metrics and story rows only exist when
// the LEFT copy has them, because the left copy's type is the one kept.
function fieldsFor(type, left) {
  return FIELDS.filter((f) => {
    if (f.sameEntryOnly && type !== 'same_entry') return false;
    if (f.group === 'metrics') return Boolean(left.metrics);
    if (f.group === 'story') return Boolean(left.story);
    return true;
  });
}

function compare(type, left, right) {
  return fieldsFor(type, left).map((f) => {
    const l = valueOf(f, left);
    const r = valueOf(f, right);
    return { key: f.key, label: f.label, group: f.group, left: l, right: r, differs: !same(l, r) };
  });
}

// ---------------------------------------------------------------------------
// List: open conflicts first (oldest detected first), then the 50 most
// recently resolved, for reference.
// ---------------------------------------------------------------------------
const LIST_SQL = `
  SELECT sc.conflict_id, sc.conflict_type, sc.detected_at, sc.resolved_at, sc.resolution,
         CASE WHEN b.business_id IS NULL THEN p.name ELSE b.name || ' (' || p.name || ')' END AS place,
         ul.full_name AS left_agent, ur.full_name AS right_agent, rb.full_name AS resolved_by_name
    FROM sync_conflict sc
    JOIN field_entry e ON e.entry_id = sc.entry_id
    LEFT JOIN business b ON b.business_id = e.business_id
    JOIN project p ON p.project_id = COALESCE(e.project_id, b.project_id)
    LEFT JOIN field_entry o ON o.entry_id = sc.other_entry_id
    -- left agent: whoever recorded the copy already on the server
    JOIN app_user ul ON ul.user_id = COALESCE(o.recorded_by, e.recorded_by)
    -- right agent: who sent the phone copy (same_entry) / the second entry
    JOIN app_user ur ON ur.user_id = CASE WHEN sc.conflict_type = 'same_entry' THEN sc.incoming_from ELSE e.recorded_by END
    LEFT JOIN app_user rb ON rb.user_id = sc.resolved_by`;

async function listConflicts() {
  const open = await query(`${LIST_SQL} WHERE sc.resolved_at IS NULL ORDER BY sc.detected_at, sc.conflict_id`);
  const resolved = await query(`${LIST_SQL} WHERE sc.resolved_at IS NOT NULL ORDER BY sc.resolved_at DESC LIMIT 50`);
  const { rows: [counts] } = await query(
    `SELECT COUNT(*) FILTER (WHERE resolved_at IS NULL)::int AS open,
            COUNT(*) FILTER (WHERE resolved_at IS NULL AND conflict_type = 'same_entry')::int AS open_same_entry,
            COUNT(*) FILTER (WHERE resolved_at IS NULL AND conflict_type = 'same_business_month')::int AS open_same_business_month,
            COUNT(*) FILTER (WHERE resolved_at IS NOT NULL)::int AS resolved
       FROM sync_conflict`
  );
  return { open: open.rows, resolved: resolved.rows, counts };
}

// ---------------------------------------------------------------------------
// Detail
// ---------------------------------------------------------------------------
async function placeAndAgents(db, conflictId) {
  const { rows: [row] } = await db.query(`${LIST_SQL} WHERE sc.conflict_id = $1`, [conflictId]);
  return row || null;
}

// Both copies, as JSON snapshots in the entrySnapshot shape. An open
// conflict compares LIVE rows (what a resolution will write over); a
// resolved one shows the copies as they were when it was found.
async function loadSides(db, c) {
  if (c.resolved_at) return { left: c.server_version, right: c.incoming_version };
  if (c.conflict_type === 'same_entry') {
    return { left: await entrySnapshot(db, c.entry_id), right: c.incoming_version };
  }
  return { left: await entrySnapshot(db, c.other_entry_id), right: await entrySnapshot(db, c.entry_id) };
}

async function getConflictDetail(conflictId) {
  const { rows: [c] } = await query(`SELECT * FROM sync_conflict WHERE conflict_id = $1`, [conflictId]);
  if (!c) return null;
  const meta = await placeAndAgents({ query }, conflictId);
  const { left, right } = await loadSides({ query }, c);
  const rows = compare(c.conflict_type, left, right);

  // Things that differ but can't be chosen here; the left copy's are kept.
  const notes = [];
  if (left.entry_type !== right.entry_type) notes.push(`The type differs (${left.entry_type} / ${right.entry_type}). The left copy's type is kept.`);
  if (left.project_id !== right.project_id || left.business_id !== right.business_id) {
    notes.push('The place differs. The left copy’s place is kept; ask the agent to fix and resubmit if it’s wrong.');
  }
  const photoIds = (s) => (s.photos || []).map((p) => p.photo_id).sort();
  if (c.conflict_type === 'same_entry' && !same(photoIds(left), photoIds(right))) {
    notes.push('The photos differ. A resolution never deletes or adds photos: the server’s photos are kept.');
  }
  // The server copy can change after the conflict was found (e.g. a
  // reviewer edit); say so, since the left column shows it as it is NOW.
  if (!c.resolved_at && c.conflict_type === 'same_entry' && c.server_version.version !== left.version) {
    notes.push(`The server copy changed since this conflict was found (version ${c.server_version.version} then, ${left.version} now). The left column shows it as it is now.`);
  }

  return { conflict: c, meta, left, right, rows, notes };
}

// ---------------------------------------------------------------------------
// Resolve (one transaction)
//
// form: { action: 'choices' | 'all_left' | 'all_right', keep: 'left'|'right'
//         (same_business_month), pick_<key>: 'left'|'right', left_version,
//         right_version }
// Returns { result: 'resolved' | 'already' | 'not_found' | 'stale' | 'invalid', ... }
// ---------------------------------------------------------------------------
async function resolveConflict({ conflictId, userId, form, ip }) {
  const action = ['choices', 'all_left', 'all_right'].includes(form.action) ? form.action : null;
  if (!action) return { result: 'invalid', error: 'Choose how to resolve this conflict.' };

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Lock the conflict first: a second click (or a second reviewer) waits
    // here, then sees resolved_at and changes nothing.
    const { rows: [c] } = await client.query(`SELECT * FROM sync_conflict WHERE conflict_id = $1 FOR UPDATE`, [conflictId]);
    if (!c) { await client.query('ROLLBACK'); return { result: 'not_found' }; }
    if (c.resolved_at) { await client.query('ROLLBACK'); return { result: 'already', resolution: c.resolution }; }

    // Then the entries, in a fixed order so two resolutions can't deadlock.
    const entryIds = [c.entry_id, c.other_entry_id].filter(Boolean).sort();
    await client.query(`SELECT 1 FROM field_entry WHERE entry_id = ANY($1) ORDER BY entry_id FOR UPDATE`, [entryIds]);

    const { left, right } = await loadSides(client, c);
    // The form carries the versions it was opened at. If either copy changed
    // meanwhile, the reviewer was choosing between things that no longer
    // exist: refuse and show the new copies.
    if (Number(form.left_version) !== left.version
        || (c.conflict_type === 'same_business_month' && Number(form.right_version) !== right.version)) {
      await client.query('ROLLBACK');
      return { result: 'stale' };
    }

    const rows = compare(c.conflict_type, left, right);
    const keep = action === 'all_left' ? 'left' : action === 'all_right' ? 'right' : form.keep === 'right' ? 'right' : 'left';
    const choices = {};
    for (const r of rows) {
      if (!r.differs) continue;
      if (action === 'all_left') choices[r.key] = 'left';
      else if (action === 'all_right') choices[r.key] = 'right';
      else choices[r.key] = form[`pick_${r.key}`] === 'right' ? 'right' : 'left';
    }

    // Which entry is written to, and which (same_business_month) is rejected.
    let winnerId, loserId = null, winner;
    if (c.conflict_type === 'same_entry') {
      winnerId = c.entry_id;
      winner = left;
    } else {
      winnerId = keep === 'left' ? c.other_entry_id : c.entry_id;
      loserId = keep === 'left' ? c.entry_id : c.other_entry_id;
      winner = keep === 'left' ? left : right;
    }
    const loser = loserId ? (keep === 'left' ? right : left) : null;

    // The chosen value for every field (unchanged ones are equal anyway).
    const final = {};
    for (const r of rows) final[r.key] = (choices[r.key] || (c.conflict_type === 'same_entry' ? 'left' : keep)) === 'left' ? r.left : r.right;
    const changes = rows.filter((r) => !same(final[r.key], valueOf(FIELDS.find((f) => f.key === r.key), winner)));

    // Approved entries are public and locked (plan #10).
    if (winner.review_status === 'approved' && changes.length) {
      await client.query('ROLLBACK');
      return { result: 'invalid', error: 'The entry you are keeping is already approved, so its values can’t change here. Keep its values.' };
    }
    if (loser && loser.review_status === 'approved') {
      await client.query('ROLLBACK');
      return { result: 'invalid', error: 'The other entry is already approved and public, so it can’t be replaced. Keep the approved entry.' };
    }
    if (winner.entry_type === 'people_served' && final.people_served == null) {
      await client.query('ROLLBACK');
      return { result: 'invalid', error: 'This is a people-served entry, so keep a copy that has a number of people served.' };
    }

    const sides = Object.values(choices);
    const allKeep = sides.every((s) => s === (c.conflict_type === 'same_entry' ? sides[0] : keep));
    let resolution;
    if (c.conflict_type === 'same_entry') {
      resolution = !sides.length || sides.every((s) => s === 'left') ? 'kept_server'
        : sides.every((s) => s === 'right') ? 'kept_incoming' : 'merged';
    } else {
      resolution = allKeep ? (keep === 'left' ? 'kept_server' : 'kept_incoming') : 'merged';
    }

    // Write the winner: chosen values, version + 1, back in the review queue
    // as it was (a resolution never approves). For kept_incoming the phone's
    // payload hash is stored too, so a retry of that same payload is a
    // harmless "duplicate" instead of a fresh conflict.
    const loc = final.location;
    await client.query(
      `UPDATE field_entry
          SET entry_date = $2, people_served = $3, note = $4,
              latitude = $5, longitude = $6, gps_accuracy_m = $7, location_source = $8,
              payload_sha256 = COALESCE($9, payload_sha256),
              version = version + 1, updated_by = $10, updated_at = now()
        WHERE entry_id = $1`,
      [winnerId, final.entry_date, final.people_served, final.note,
        loc.latitude, loc.longitude, loc.gps_accuracy_m, loc.location_source,
        c.conflict_type === 'same_entry' && resolution === 'kept_incoming' ? c.incoming_version.payload_sha256 || null : null,
        userId]
    );
    if (winner.metrics) {
      await client.query(
        `UPDATE business_metric
            SET reporting_month = COALESCE($2, reporting_month), employee_count = $3, hours_worked = $4, revenue_sbd = $5,
                cogs_sbd = $6, wages_sbd = $7, other_costs_sbd = $8, roadblocks = $9
          WHERE entry_id = $1`,
        [winnerId, final.reporting_month ?? null, final.employee_count, final.hours_worked, final.revenue_sbd,
          final.cogs_sbd, final.wages_sbd, final.other_costs_sbd, final.roadblocks]
      );
    }
    if (winner.story) {
      await client.query(`UPDATE story SET title = $2, body = $3, updated_at = now() WHERE story_id = $1`,
        [winner.story.story_id, final.title, final.body]);
    }

    if (loserId) {
      await client.query(
        `UPDATE field_entry
            SET review_status = 'rejected', review_note = $2, reviewed_by = $3, reviewed_at = now(), updated_at = now()
          WHERE entry_id = $1`,
        [loserId, LOSER_NOTE, userId]
      );
    }

    await client.query(
      `UPDATE sync_conflict SET resolution = $2, resolved_by = $3, resolved_at = now() WHERE conflict_id = $1`,
      [conflictId, resolution, userId]
    );
    // Close the red unresolved_conflict alert on this conflict row.
    await client.query(
      `UPDATE alert a SET resolved_at = now(), resolved_by = $2
         FROM alert_rule r
        WHERE a.rule_id = r.rule_id AND r.rule_key = 'unresolved_conflict'
          AND a.entity_type = 'sync_conflict' AND a.entity_id = $1 AND a.resolved_at IS NULL`,
      [String(conflictId), userId]
    );

    // The saved values can open or close entry alerts (e.g. revenue_spike),
    // and a changed month can meet a third entry for the same business.
    const saved = await entrySnapshot(client, winnerId);
    await runEntryAlertsForSnapshot(client, saved);
    await checkSameBusinessMonth(client, saved, userId);

    const oldVals = {};
    const newVals = {};
    for (const r of changes) {
      oldVals[r.key] = valueOf(FIELDS.find((f) => f.key === r.key), winner);
      newVals[r.key] = final[r.key];
    }
    await client.query(
      `INSERT INTO audit_log (user_id, action, table_name, record_id, details, ip_address)
       VALUES ($1, 'resolve_conflict', 'sync_conflict', $2, $3, $4)`,
      [userId, String(conflictId), {
        conflict_type: c.conflict_type, resolution, kept_entry_id: winnerId, rejected_entry_id: loserId,
        choices, to_version: saved.version, old: oldVals, new: newVals,
      }, ip || null]
    );

    await client.query('COMMIT');
    return { result: 'resolved', resolution, kept_entry_id: winnerId, rejected_entry_id: loserId, version: saved.version };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { listConflicts, getConflictDetail, resolveConflict, LOSER_NOTE, FIELDS };
