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
//
// The page calls the left copy "A" and the right copy "B". An open conflict
// also gets hints the app works out itself (which copy is newer, a reviewer's
// edit, how far apart the locations are, empty versus filled fields) and,
// on request, an AI merge suggestion (suggestMerge below). The suggestion is
// never stored and never resolves anything: staff press Resolve themselves.
const { pool, query } = require('../db/pool');
const { entrySnapshot, checkSameBusinessMonth, runEntryAlertsForSnapshot } = require('./sync');
const { createAi, AiUnavailableError } = require('./ai');
const { scrub } = require('./scrub');

const LOSER_NOTE = 'Replaced during conflict resolution.';

// ---------------------------------------------------------------------------
// The fields a reviewer can choose between. `group` says where the value
// lives; `kind` says how it's shown. Location is one choice (lat, lng,
// accuracy and source together), so a merge can never pair one copy's
// latitude with the other's longitude. Place, entry type and photos are NOT
// choosable: they're shown in the notes, and the left copy's are kept.
//
// A value is `undefined` when the snapshot doesn't have that field at all
// (an old or hand-written snapshot): "Not recorded in this copy". It's
// `null` when the copy has the field and it's empty: "Empty". Missing values
// are never counted as matching or as differing.
// ---------------------------------------------------------------------------
const pickLocation = (s) => {
  if (s.latitude === undefined && s.location_source === undefined) return undefined;
  return {
    latitude: s.latitude ?? null, longitude: s.longitude ?? null,
    gps_accuracy_m: s.gps_accuracy_m ?? null, location_source: s.location_source ?? null,
  };
};
const FIELDS = [
  { key: 'entry_date', label: 'Entry date', group: 'entry', kind: 'date', get: (s) => s.entry_date },
  { key: 'people_served', label: 'People served', group: 'entry', kind: 'number', get: (s) => s.people_served },
  { key: 'note', label: 'Note', group: 'entry', kind: 'text', get: (s) => s.note },
  { key: 'location', label: 'Location', group: 'entry', kind: 'location', get: pickLocation },
  // Both entries of a same_business_month pair have the same month by
  // definition, so the month is only a choice for same_entry.
  { key: 'reporting_month', label: 'Reporting month', group: 'metrics', kind: 'month', sameEntryOnly: true },
  { key: 'employee_count', label: 'Employees', group: 'metrics', kind: 'number' },
  { key: 'hours_worked', label: 'Hours worked', group: 'metrics', kind: 'number' },
  { key: 'revenue_sbd', label: 'Revenue', group: 'metrics', kind: 'sbd' },
  { key: 'cogs_sbd', label: 'Cost of goods', group: 'metrics', kind: 'sbd' },
  { key: 'wages_sbd', label: 'Wages', group: 'metrics', kind: 'sbd' },
  { key: 'other_costs_sbd', label: 'Other costs', group: 'metrics', kind: 'sbd' },
  { key: 'roadblocks', label: 'Roadblocks (internal only)', group: 'metrics', kind: 'text' },
  { key: 'title', label: 'Story title', group: 'story', kind: 'text' },
  { key: 'body', label: 'Story text', group: 'story', kind: 'story' },
];
const FIELD_BY_KEY = Object.fromEntries(FIELDS.map((f) => [f.key, f]));

// undefined = not in this snapshot, null = empty.
const valueOf = (f, s) => {
  if (!s) return undefined;
  if (f.get) return f.get(s);
  const part = s[f.group];
  if (part === undefined) return undefined;
  if (part === null) return null;
  return part[f.key];
};
const isEmpty = (v) => v === null || v === '';
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

// Fields that apply to this conflict.
//   same_entry: metrics and story rows only when the LEFT copy has them,
//     because the left copy's type is the one kept and written.
//   same_business_month: both are business reports, so the metrics are
//     ALWAYS compared, whatever happens to be in the left snapshot.
function fieldsFor(type, left, right) {
  return FIELDS.filter((f) => {
    if (f.sameEntryOnly && type !== 'same_entry') return false;
    if (f.group === 'metrics') return type === 'same_business_month' || Boolean(left.metrics);
    if (f.group === 'story') return type === 'same_business_month' ? Boolean(left.story || right.story) : Boolean(left.story);
    return true;
  });
}

// state: 'differs' | 'same' | 'missing' (one copy doesn't have the field).
function compare(type, left, right) {
  return fieldsFor(type, left, right).map((f) => {
    const l = valueOf(f, left);
    const r = valueOf(f, right);
    const state = l === undefined || r === undefined ? 'missing' : same(l, r) ? 'same' : 'differs';
    return { key: f.key, label: f.label, kind: f.kind, group: f.group, left: l, right: r, state, differs: state === 'differs' };
  });
}

// ---------------------------------------------------------------------------
// Formatting (pure, so tests can check exactly what staff see).
// Times in Honiara time, as everywhere in the field admin pages.
// ---------------------------------------------------------------------------
const TZ = 'Pacific/Guadalcanal';
const timeFmt = new Intl.DateTimeFormat('en-AU', { timeZone: TZ, day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
const dateFmt = new Intl.DateTimeFormat('en-AU', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
const monthFmt = new Intl.DateTimeFormat('en-AU', { timeZone: 'UTC', month: 'long', year: 'numeric' });
const validDate = (t) => t != null && !Number.isNaN(new Date(t).getTime());
const fmtTime = (t) => (validDate(t) ? timeFmt.format(new Date(t)) : null);
const fmtDate = (d) => (validDate(`${d}T00:00:00Z`) ? dateFmt.format(new Date(`${d}T00:00:00Z`)) : String(d));
const fmtMonth = (d) => (validDate(`${String(d).slice(0, 10)}T00:00:00Z`) ? monthFmt.format(new Date(`${String(d).slice(0, 10)}T00:00:00Z`)) : String(d));
const fmtNumber = (n) => Number(n).toLocaleString('en-AU', { maximumFractionDigits: 2 });
const words = (t) => String(t || '').trim().split(/\s+/).filter(Boolean).length;

// Distance between two GPS points, metres (haversine).
function metresApart(a, b) {
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.latitude - a.latitude);
  const dLng = rad(b.longitude - a.longitude);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(h));
}
const fmtDistance = (m) => (m < 100 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(1)} km`);
const hasGps = (v) => v && v.location_source !== 'project_default' && v.latitude != null && v.longitude != null;
const fmtAccuracy = (v) => (v.gps_accuracy_m != null ? `±${fmtNumber(Math.round(v.gps_accuracy_m))} m` : 'accuracy not recorded');

// One line about how two locations relate: "0.2 km apart (±12 m / ±30 m)".
function locationGap(l, r) {
  if (l === undefined || r === undefined) return null;
  if (hasGps(l) && hasGps(r)) {
    const m = metresApart(l, r);
    return { metres: m, text: `${fmtDistance(m)} apart (${fmtAccuracy(l)} / ${fmtAccuracy(r)})` };
  }
  if (!hasGps(l) && !hasGps(r)) return { metres: null, text: 'Neither copy has a GPS reading' };
  return { metres: null, text: `Only ${hasGps(l) ? 'A' : 'B'} has a GPS reading` };
}

const LONG = 160;
// What staff see for one value: { text, full?, missing?, empty? }.
function display(kind, v) {
  if (v === undefined) return { text: 'Not recorded in this copy', missing: true };
  if (kind === 'location') {
    if (v === null) return { text: 'Empty', empty: true };
    if (v.location_source === 'project_default') return { text: 'No GPS (the place’s own location)' };
    if (!hasGps(v)) return { text: 'No GPS reading', empty: true };
    return { text: `GPS, ${fmtAccuracy(v)}` };
  }
  if (isEmpty(v)) return { text: 'Empty', empty: true };
  if (kind === 'date') return { text: fmtDate(v) };
  if (kind === 'month') return { text: fmtMonth(v) };
  if (kind === 'number') return { text: fmtNumber(v) };
  if (kind === 'sbd') return { text: `SBD ${fmtNumber(v)}` };
  const text = String(v);
  if (text.length > LONG) return { text: `${text.slice(0, LONG).replace(/\s+\S*$/, '')}…`, full: text };
  return { text };
}

const joinAnd = (items) => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// "2 fields differ: People served (175 vs 180) and Note."
function summaryLine(rows) {
  const differing = rows.filter((r) => r.state === 'differs');
  const missing = rows.filter((r) => r.state === 'missing');
  const parts = [];
  if (differing.length) {
    const named = differing.map((r) => {
      if (r.kind === 'location') {
        const gap = locationGap(r.left, r.right);
        return gap && gap.metres != null ? `Location (${fmtDistance(gap.metres)} apart)` : 'Location';
      }
      const a = display(r.kind, r.left);
      const b = display(r.kind, r.right);
      const short = !a.full && !b.full && a.text.length <= 24 && b.text.length <= 24 && !['text', 'story'].includes(r.kind);
      return short ? `${r.label} (${a.text} vs ${b.text})` : r.label;
    });
    parts.push(`${plural(differing.length, 'field differs', 'fields differ')}: ${joinAnd(named)}.`);
  }
  if (missing.length) {
    if (!differing.length) parts.push('No differences in the fields both copies have.');
    parts.push(`${plural(missing.length, 'field', 'fields')} can’t be compared because one copy doesn’t have ${missing.length === 1 ? 'it' : 'them'}: ${joinAnd(missing.map((r) => r.label))}.`);
  }
  if (!parts.length) parts.push('The two copies match in every field shown here.');
  return parts.join(' ');
}

// ---------------------------------------------------------------------------
// Hints: plain facts the app works out itself, no AI. Shown on every open
// conflict, and sent to the AI with the suggestion request. They say "A" and
// "B", never who the agents are.
// ---------------------------------------------------------------------------
function computeHints({ type, left, right, rows, sides, staffEdited = {} }) {
  const hints = [];
  const copy = type === 'same_business_month' ? 'report' : 'copy';
  const ta = sides.left.recordedAt ? new Date(sides.left.recordedAt).getTime() : NaN;
  const tb = sides.right.recordedAt ? new Date(sides.right.recordedAt).getTime() : NaN;
  if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) {
    const newer = tb > ta ? 'B' : 'A';
    hints.push(`${newer} was recorded later (A ${fmtTime(sides.left.recordedAt)}, B ${fmtTime(sides.right.recordedAt)}).`);
  } else if (Number.isFinite(ta) && Number.isFinite(tb)) {
    hints.push(`A and B were recorded at the same time (${fmtTime(sides.left.recordedAt)}).`);
  }
  if (type === 'same_entry' && Number.isInteger(right.base_version) && Number.isInteger(left.version) && left.version > right.base_version) {
    hints.push(`B was edited from version ${right.base_version}, so it doesn’t include the changes in version ${left.version} on the server.`);
  }
  if (staffEdited.left) hints.push(`A reviewer edited ${type === 'same_entry' ? 'the server copy (A)' : 'report A'} in the admin pages.`);
  if (staffEdited.right) hints.push('A reviewer edited report B in the admin pages.');
  const loc = rows.find((r) => r.key === 'location');
  if (loc && loc.state === 'differs') {
    const gap = locationGap(loc.left, loc.right);
    if (gap && gap.metres != null) {
      const worst = Math.max(loc.left.gps_accuracy_m ?? 0, loc.right.gps_accuracy_m ?? 0);
      hints.push(`The locations are ${gap.text}, ${gap.metres <= worst ? 'within the accuracy of the readings' : 'further apart than the readings’ accuracy'}.`);
    } else if (gap) {
      hints.push(`${gap.text}.`);
    }
    for (const [side, v] of [['A', loc.left], ['B', loc.right]]) {
      if (hasGps(v) && v.gps_accuracy_m != null && v.gps_accuracy_m > 100) hints.push(`${side}’s GPS reading is rough (${fmtAccuracy(v)}).`);
    }
  }
  for (const r of rows) {
    if (r.state !== 'differs' || r.kind === 'location') continue;
    if (isEmpty(r.left) && !isEmpty(r.right)) hints.push(`${r.label} is empty in A and filled in B.`);
    if (!isEmpty(r.left) && isEmpty(r.right)) hints.push(`${r.label} is filled in A and empty in B.`);
  }
  for (const r of rows) {
    if (r.state === 'missing') hints.push(`${r.label} isn’t recorded in ${r.left === undefined ? 'A' : 'B'}’s ${copy}, so it can’t be compared.`);
  }
  return hints;
}

// ---------------------------------------------------------------------------
// The AI merge suggestion (feature conflict_merge, lib/ai.js).
//
// SENT: the entry type, "Agent A" / "Agent B" (never names), when each copy
// was recorded and synced, which copy is on the server, the hints above, and
// for each DIFFERING field only: its label and the two values. Notes, titles
// and roadblocks go through lib/scrub.js. Locations are sent as GPS accuracy
// only (the distance is in the hints).
// NEVER SENT: story text (only "A is N words, B is M words"), coordinates,
// photos, consent data, people's names, place or business names.
//
// buildConflictPrompt() is pure: test/conflicts-ai.test.js checks the exact
// text. Nothing it returns is stored.
// ---------------------------------------------------------------------------
const AI_TIMEOUT_MS = 10_000;
const ENTRY_TYPE_WORDS = { visit: 'visit', people_served: 'people-served count', business_metrics: 'monthly business report', story: 'story' };
const MAX_AI_VALUE = 300;

function aiValue(kind, v, lists) {
  if (v === undefined) return 'not recorded';
  if (kind === 'location') {
    if (!v || !hasGps(v)) return v && v.location_source === 'project_default' ? 'no GPS (place default)' : 'no GPS reading';
    return `GPS, ${fmtAccuracy(v)}`;
  }
  if (isEmpty(v)) return 'empty';
  if (kind === 'text') {
    const clean = scrub(String(v), lists).replace(/\s+/g, ' ').trim();
    return JSON.stringify(clean.length > MAX_AI_VALUE ? `${clean.slice(0, MAX_AI_VALUE)}…` : clean);
  }
  return display(kind, v).text;
}

function buildConflictPrompt({ type, entryType, sides, rows, hints, sameAgent = false, scrubLists = {} }) {
  const lists = { names: scrubLists.names || [], businesses: scrubLists.businesses || [] };
  const pair = type === 'same_business_month';
  const what = ENTRY_TYPE_WORDS[entryType] || 'field entry';
  const time = (t) => fmtTime(t) || 'unknown';
  const lines = [];
  lines.push(pair
    ? `Two field agents' reports cover the same business and month (${what}). Staff must keep one report.`
    : `Two copies of the same field entry (${what}) disagree. Staff must choose, for each differing field, which copy's value to keep.`);
  lines.push('');
  lines.push(`Copy A: ${pair ? 'the report already on the server' : 'the copy already on the server'}. Sent by Agent A. Recorded ${time(sides.left.recordedAt)}, synced ${time(sides.left.syncedAt)} (Honiara time).`);
  lines.push(`Copy B: ${pair ? 'the report that arrived later' : 'the copy a phone sent later'}. Sent by ${sameAgent ? 'Agent A again' : 'Agent B'}. Recorded ${time(sides.right.recordedAt)}, synced ${time(sides.right.syncedAt)} (Honiara time).`);
  lines.push('');
  lines.push('Fields that differ:');
  const differing = rows.filter((r) => r.state === 'differs');
  for (const r of differing) {
    if (r.kind === 'story') {
      lines.push(`- ${r.key} (${r.label}): story text differs, A is ${words(r.left)} words, B is ${words(r.right)} words`);
    } else {
      lines.push(`- ${r.key} (${r.label}): A = ${aiValue(r.kind, r.left, lists)} | B = ${aiValue(r.kind, r.right, lists)}`);
    }
  }
  lines.push('');
  lines.push('Facts the app worked out:');
  for (const h of hints) lines.push(`- ${h}`);
  lines.push('');
  lines.push(pair
    ? 'Reply with JSON only, no other text: {"summary": "2 or 3 short plain sentences for staff", "keep": "A" or "B", "picks": {"<field key>": "A" or "B"}}'
    : 'Reply with JSON only, no other text: {"summary": "2 or 3 short plain sentences for staff", "picks": {"<field key>": "A" or "B"}} with one pick for each field that differs.');
  const system = 'You help staff of a small charity resolve a sync conflict between two copies of a field report. '
    + 'Base your advice only on the facts given. Don’t invent facts, names or numbers. Be brief and plain. Staff make the final choice.';
  return { system, prompt: lines.join('\n') };
}

// The model's reply -> { summary, picks: { key: 'left'|'right' }, keep } or
// null if it isn't usable. Picks for fields that don't differ are ignored.
function parseSuggestion(text, { type, differingKeys }) {
  const raw = String(text || '');
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let data;
  try { data = JSON.parse(raw.slice(start, end + 1)); } catch { return null; }
  if (!data || typeof data !== 'object' || typeof data.summary !== 'string') return null;
  const summary = data.summary.replace(/\s+/g, ' ').trim();
  if (!summary || summary.length > 700) return null;
  const side = (v) => (v === 'A' || v === 'a' ? 'left' : v === 'B' || v === 'b' ? 'right' : null);
  const picks = {};
  if (data.picks && typeof data.picks === 'object' && !Array.isArray(data.picks)) {
    for (const key of differingKeys) {
      const s = side(data.picks[key]);
      if (s) picks[key] = s;
    }
  }
  const keep = type === 'same_business_month' ? side(data.keep) : null;
  return { summary, picks, keep };
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new AiUnavailableError(`Conflict suggestion passed the ${ms} ms cap`, null, { timedOut: true })), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// Names that must never reach the AI: the agents on both sides, the people
// they recorded consent for (and guardians), and every business name.
async function scrubListsFor(db, userIds) {
  const ids = [...new Set(userIds.filter(Boolean))];
  const { rows: agents } = await db.query(`SELECT full_name FROM app_user WHERE user_id = ANY($1)`, [ids]);
  const { rows: people } = await db.query(`SELECT person_name, guardian_name FROM consent_record WHERE recorded_by = ANY($1)`, [ids]);
  const { rows: biz } = await db.query(`SELECT name FROM business`);
  return {
    names: [...agents.map((a) => a.full_name), ...people.flatMap((p) => [p.person_name, p.guardian_name])].filter(Boolean),
    businesses: biz.map((b) => b.name),
  };
}

// One AI call for an open conflict. Returns
//   { status: 'ok', summary, picks, keep } | { status: 'unavailable' }
//   | { status: 'resolved' } | null (no such conflict).
// makeAi(timeoutMs) builds the client; tests inject a stub.
async function suggestMerge({ conflictId, makeAi = (timeoutMs) => createAi({ timeoutMs }) }) {
  const detail = await getConflictDetail(conflictId);
  if (!detail) return null;
  if (detail.conflict.resolved_at) return { status: 'resolved', detail };
  const differingKeys = detail.rows.filter((r) => r.state === 'differs').map((r) => r.key);
  if (!differingKeys.length && detail.conflict.conflict_type === 'same_entry') return { status: 'unavailable', detail };
  const lists = await scrubListsFor({ query }, [detail.meta.left_agent_id, detail.meta.right_agent_id]);
  const { system, prompt } = buildConflictPrompt({
    type: detail.conflict.conflict_type, entryType: detail.left.entry_type, sides: detail.sides, rows: detail.rows,
    hints: detail.hints, sameAgent: detail.meta.left_agent_id === detail.meta.right_agent_id, scrubLists: lists,
  });
  let out;
  try {
    out = await withTimeout(makeAi(AI_TIMEOUT_MS).complete({ feature: 'conflict_merge', system, prompt, maxTokens: 2000 }), AI_TIMEOUT_MS);
  } catch (err) {
    // Down, slow, refused, or anything unexpected: the page works without it.
    if (!(err instanceof AiUnavailableError || err?.name === 'AiUnavailableError')) console.error('[conflicts] suggestion failed:', err.message);
    return { status: 'unavailable', detail };
  }
  const parsed = parseSuggestion(out.text, { type: detail.conflict.conflict_type, differingKeys });
  if (!parsed) return { status: 'unavailable', detail };
  return { status: 'ok', ...parsed, detail };
}

// ---------------------------------------------------------------------------
// List: open conflicts first (oldest detected first), then the 50 most
// recently resolved, for reference.
// ---------------------------------------------------------------------------
const LIST_SQL = `
  SELECT sc.conflict_id, sc.conflict_type, sc.detected_at, sc.resolved_at, sc.resolution,
         CASE WHEN b.business_id IS NULL THEN p.name ELSE b.name || ' (' || p.name || ')' END AS place,
         b.name AS business_name,
         ul.full_name AS left_agent, ur.full_name AS right_agent, rb.full_name AS resolved_by_name,
         ul.user_id AS left_agent_id, ur.user_id AS right_agent_id,
         e.synced_at AS entry_synced_at, e.review_status AS entry_status, e.version AS entry_version,
         o.synced_at AS other_synced_at, o.review_status AS other_status, o.version AS other_version,
         ue.role AS entry_updated_by_role, uo.role AS other_updated_by_role
    FROM sync_conflict sc
    JOIN field_entry e ON e.entry_id = sc.entry_id
    LEFT JOIN business b ON b.business_id = e.business_id
    JOIN project p ON p.project_id = COALESCE(e.project_id, b.project_id)
    LEFT JOIN field_entry o ON o.entry_id = sc.other_entry_id
    -- left agent: whoever recorded the copy already on the server
    JOIN app_user ul ON ul.user_id = COALESCE(o.recorded_by, e.recorded_by)
    -- right agent: who sent the phone copy (same_entry) / the second entry
    JOIN app_user ur ON ur.user_id = CASE WHEN sc.conflict_type = 'same_entry' THEN sc.incoming_from ELSE e.recorded_by END
    LEFT JOIN app_user rb ON rb.user_id = sc.resolved_by
    LEFT JOIN app_user ue ON ue.user_id = e.updated_by
    LEFT JOIN app_user uo ON uo.user_id = o.updated_by`;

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
  if (c.resolved_at) return { left: c.server_version || {}, right: c.incoming_version || {} };
  if (c.conflict_type === 'same_entry') {
    return { left: await entrySnapshot(db, c.entry_id), right: c.incoming_version };
  }
  return { left: await entrySnapshot(db, c.other_entry_id), right: await entrySnapshot(db, c.entry_id) };
}

// Who/when for each column. Entry links come from sync_conflict's own
// entry_id / other_entry_id, never from the snapshots (an old snapshot may
// not have them); the status and version next to a link are the LIVE ones.
function describeSides(c, meta, left, right) {
  const pair = c.conflict_type === 'same_business_month';
  const live = (id, status, version) => ({ entryId: id, status: status || null, version: version ?? null });
  return {
    left: {
      title: pair ? 'Report A' : 'Copy A', role: pair ? 'Already on the server' : 'The server copy',
      agent: meta.left_agent, recordedAt: left.recorded_at || null,
      syncedAt: pair ? meta.other_synced_at : meta.entry_synced_at,
      version: left.version ?? null,
      entry: pair ? live(c.other_entry_id, meta.other_status, meta.other_version) : live(c.entry_id, meta.entry_status, meta.entry_version),
    },
    right: {
      title: pair ? 'Report B' : 'Copy B', role: pair ? 'Arrived later' : 'Sent later from a phone',
      agent: meta.right_agent, recordedAt: right.recorded_at || null,
      // A phone copy reaches the server at the moment the conflict is found.
      syncedAt: pair ? meta.entry_synced_at : c.detected_at,
      version: pair ? right.version ?? null : null,
      baseVersion: pair ? null : right.base_version ?? null,
      entry: live(c.entry_id, meta.entry_status, meta.entry_version),
    },
  };
}

// Resolved conflicts: which side was kept, per field where the audit row
// says so (a merge), otherwise from the resolution.
async function keptChoices(c) {
  if (!c.resolved_at) return null;
  const { rows: [a] } = await query(
    `SELECT details FROM audit_log WHERE action = 'resolve_conflict' AND table_name = 'sync_conflict' AND record_id = $1
      ORDER BY audit_id DESC LIMIT 1`, [String(c.conflict_id)]);
  const d = a?.details || {};
  let side = c.resolution === 'kept_server' ? 'left' : c.resolution === 'kept_incoming' ? 'right' : null;
  if (c.conflict_type === 'same_business_month' && d.kept_entry_id) side = d.kept_entry_id === c.other_entry_id ? 'left' : 'right';
  return { side, fields: d.choices && typeof d.choices === 'object' ? d.choices : {} };
}

// The whole page, as plain data. Pure (no database), so tests can feed it
// any snapshot, including the old partial ones.
function describeConflict({ conflict: c, meta, left, right, staffEdited = {}, kept = null }) {
  const type = c.conflict_type;
  const pair = type === 'same_business_month';
  const rows = compare(type, left, right).map((r) => {
    const keptSide = kept ? (pair ? kept.side : kept.fields[r.key] || (r.state === 'differs' ? kept.side : null)) : null;
    return { ...r, shown: { left: display(r.kind, r.left), right: display(r.kind, r.right) },
      gap: r.kind === 'location' ? locationGap(r.left, r.right) : null, kept: keptSide };
  });
  const sides = describeSides(c, meta, left, right);
  const month = valueOf(FIELD_BY_KEY.reporting_month, left) || valueOf(FIELD_BY_KEY.reporting_month, right);
  const title = pair
    ? `Two ${month ? `${fmtMonth(month)} ` : ''}reports for ${meta.business_name || meta.place}`
    : `${meta.place}: two versions of one entry`;

  // Things that differ but can't be chosen here; the left copy's are kept.
  const notes = [];
  if (left.entry_type && right.entry_type && left.entry_type !== right.entry_type) {
    notes.push(`The type differs (${left.entry_type} / ${right.entry_type}). A’s type is kept.`);
  }
  if ('project_id' in left && 'project_id' in right
      && (left.project_id !== right.project_id || left.business_id !== right.business_id)) {
    notes.push('The place differs. A’s place is kept; ask the agent to fix and resubmit if it’s wrong.');
  }
  const photoIds = (s) => (s.photos || []).map((p) => p.photo_id).sort();
  if (type === 'same_entry' && Array.isArray(left.photos) && Array.isArray(right.photos) && !same(photoIds(left), photoIds(right))) {
    notes.push('The photos differ. A resolution never deletes or adds photos: the server’s photos are kept.');
  }
  // The server copy can change after the conflict was found (e.g. a
  // reviewer edit); say so, since column A shows it as it is NOW.
  if (!c.resolved_at && type === 'same_entry' && c.server_version?.version != null && c.server_version.version !== left.version) {
    notes.push(`The server copy changed since this conflict was found (version ${c.server_version.version} then, ${left.version} now). Column A shows it as it is now.`);
  }

  const hints = c.resolved_at ? [] : computeHints({ type, left, right, rows, sides, staffEdited });
  return {
    conflict: c, meta, left, right, rows, sides, notes, hints, title,
    summary: summaryLine(rows),
    differing: rows.filter((r) => r.state !== 'same'),
    matching: rows.filter((r) => r.state === 'same'),
    kept,
  };
}

async function getConflictDetail(conflictId) {
  const { rows: [c] } = await query(`SELECT * FROM sync_conflict WHERE conflict_id = $1`, [conflictId]);
  if (!c) return null;
  const meta = await placeAndAgents({ query }, conflictId);
  const { left, right } = await loadSides({ query }, c);
  const staffEdited = c.resolved_at ? {} : c.conflict_type === 'same_entry'
    ? { left: ['admin', 'editor'].includes(meta.entry_updated_by_role) }
    : { left: ['admin', 'editor'].includes(meta.other_updated_by_role), right: ['admin', 'editor'].includes(meta.entry_updated_by_role) };
  return describeConflict({ conflict: c, meta, left, right, staffEdited, kept: await keptChoices(c) });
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
      else {
        // A pair's page has one "Keep this report" choice, so a field without
        // its own pick follows it; a same_entry field defaults to A.
        const pick = form[`pick_${r.key}`];
        choices[r.key] = pick === 'right' || pick === 'left' ? pick : c.conflict_type === 'same_business_month' ? keep : 'left';
      }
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
    for (const r of rows) {
      // A field one copy doesn't have can't be chosen: keep what's there.
      if (r.state === 'missing') { final[r.key] = valueOf(FIELD_BY_KEY[r.key], winner) ?? null; continue; }
      final[r.key] = (choices[r.key] || (c.conflict_type === 'same_entry' ? 'left' : keep)) === 'left' ? r.left : r.right;
    }
    const changes = rows.filter((r) => !same(final[r.key], valueOf(FIELD_BY_KEY[r.key], winner)));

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
      oldVals[r.key] = valueOf(FIELD_BY_KEY[r.key], winner);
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

module.exports = {
  listConflicts, getConflictDetail, resolveConflict, suggestMerge, LOSER_NOTE, FIELDS,
  // pure parts, for tests
  compare, describeConflict, display, summaryLine, computeHints, buildConflictPrompt, parseSuggestion, locationGap, AI_TIMEOUT_MS,
};
