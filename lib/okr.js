// OKRs for the staff Goals page (/admin/okrs, routes/admin-okrs.js) and the
// Goals strip on the Overview (/admin). Owner: Michael.
// Spec: "OKR and Database Spec (draft)".
//
// The numbers come from three database views (db/migrations/006_okr_views.sql,
// also in db/schema.sql): v_okr_activation, v_okr_retention and
// v_okr_freshness. Keeping the definitions in SQL means the page, a psql
// session on RDS and any future report all agree. This file only reads one
// row from each and adds the CRM pipeline, which reuses lib/crm.js.

const { query } = require('../db/pool');
const crm = require('./crm');

// Targets and windows. Ash (PO) owns these numbers: change them here and
// nowhere else in JS. The windows are ALSO written into the views as
// interval '7 days' / '30 days' (SQL can't read a JS constant);
// test/okr.test.js fails if the two disagree, so change both together.
// SRCA may move the retention window to 45 days if sites end up being
// visited monthly rather than every few weeks.
// Results freshness uses the same 30-day window as retention: "reported on in
// the last month" is the same idea for a place as for a person.
const OKR_TARGETS = Object.freeze({
  activationPct: 80,
  retentionPct: 75,
  retentionWindowDays: 30,
  activationWindowDays: 7,
});

// One sentence per KR in plain words, shown on the card and used in the
// chart's aria-label. Kept here (not in the view) so the wording and the
// definition sit next to the targets they describe.
const KR_TEXT = Object.freeze({
  activation: `Share of field staff (accounts at least ${OKR_TARGETS.activationWindowDays} days old) whose first approved entry came within ${OKR_TARGETS.activationWindowDays} days of joining.`,
  retention: `Share of field staff who started reporting at least ${OKR_TARGETS.retentionWindowDays} days ago and had an entry approved in the last ${OKR_TARGETS.retentionWindowDays} days.`,
  freshness: `Share of active projects and operating businesses with an approved entry in the last ${OKR_TARGETS.retentionWindowDays} days.`,
});

// pg returns NUMERIC as a string; the page wants a number, or null for
// "not enough data yet" (the view's NULLIF on an empty base).
const toPct = (v) => (v == null ? null : Number(v));

function shapeRow(key, row, { target = null, unit } = {}) {
  const r = row || { numerator: 0, denominator: 0, pct: null, as_of: null };
  return {
    key,
    numerator: r.numerator,
    denominator: r.denominator,
    pct: r.denominator ? toPct(r.pct) : null,
    target,
    asOf: r.as_of,
    unit,
    text: KR_TEXT[key],
  };
}

// The two KRs (what the Overview strip needs). Throws if the views are
// missing or the database is down; callers decide what to show instead.
async function getKeyResults(q = query) {
  const [act, ret] = await Promise.all([
    q('SELECT numerator, denominator, pct, as_of FROM v_okr_activation'),
    q('SELECT numerator, denominator, pct, as_of FROM v_okr_retention'),
  ]);
  return [
    { ...shapeRow('activation', act.rows[0], { target: OKR_TARGETS.activationPct, unit: 'field staff' }), title: 'Activation' },
    { ...shapeRow('retention', ret.rows[0], { target: OKR_TARGETS.retentionPct, unit: 'field staff' }), title: 'Retention' },
  ];
}

async function getFreshness(q = query) {
  const { rows: [row] } = await q('SELECT numerator, denominator, pct, as_of FROM v_okr_freshness');
  return { ...shapeRow('freshness', row, { unit: 'places' }), title: 'Results freshness' };
}

// Supporter pipeline: contacts per CRM status in the CRM's own order
// (crm.STATUSES), plus the share of inquiries past the 5-business-day flag.
// The flag is crm.countNeedsReply(): the same rule as the "Needs a reply"
// filter on /admin/inquiries, so the two numbers always agree. The base is
// every inquiry that isn't spam (spam never needs a reply).
async function getPipeline(q = query, { countNeedsReply = crm.countNeedsReply } = {}) {
  const [byStatus, inquiries, overdue] = await Promise.all([
    q('SELECT status, count(*)::int AS n FROM contact GROUP BY status'),
    q('SELECT count(*)::int AS n FROM inquiry WHERE NOT is_spam'),
    countNeedsReply(),
  ]);
  const counts = Object.fromEntries(byStatus.rows.map((r) => [r.status, r.n]));
  const statuses = Object.entries(crm.STATUSES).map(([key, label]) => ({ key, label, count: counts[key] || 0 }));
  const total = inquiries.rows[0].n;
  return {
    statuses,
    max: Math.max(0, ...statuses.map((s) => s.count)),
    overdue: { numerator: overdue, denominator: total, pct: total ? Math.round((1000 * overdue) / total) / 10 : null },
    replyAfterDays: crm.REPLY_AFTER_DAYS,
  };
}

// Everything the Goals page shows. Each part is loaded on its own, so one
// failing query blanks one card, not the page.
async function getGoalsPage(q = query) {
  const settle = async (fn) => { try { return { ok: true, value: await fn(q) }; } catch (err) {
    console.error('[okr] could not load a goals section:', err.code || err.message);
    return { ok: false };
  } };
  const [krs, freshness, pipeline] = await Promise.all([settle(getKeyResults), settle(getFreshness), settle(getPipeline)]);
  return { krs, freshness, pipeline };
}

// Words for one bar: the aria-label of the SVG and the hidden table read
// the same thing a sighted person sees.
function describeKr(kr) {
  const target = kr.target == null ? '' : ` Target ${kr.target}%.`;
  if (kr.pct == null) return `${kr.title}: not enough data yet.${target}`;
  return `${kr.title}: ${kr.pct}%, ${kr.numerator} of ${kr.denominator} ${kr.unit}.${target}`;
}

module.exports = { OKR_TARGETS, KR_TEXT, getKeyResults, getFreshness, getPipeline, getGoalsPage, describeKr };
