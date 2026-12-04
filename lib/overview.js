// IS 403 (meaningful metric): loads the numbers on the staff Overview
// (views/admin/dashboard.ejs). Main decision: each part (goals, action list,
// field counts) loads on its own and fails on its own, so one broken query
// shows a notice for that part while the rest of the dashboard still works.
const { query } = require('../db/pool');
const { hasPermission } = require('../middleware/permissions');
const { getKeyResults } = require('./okr');
const { ACTION_LINES, getActionItems } = require('./dashboard');

const OTHER_ACTION_LINES = ACTION_LINES.filter(({ key }) => key !== 'review' && key !== 'conflicts');

// Counted live in the database, not cached, so the numbers match the review
// queue a click away. "Recently synced" counts people, not syncs (DISTINCT
// user), over 7 days, and only active field accounts, so one busy phone or a
// disabled account can't make the team look more active than it is.
async function getFieldMetrics() {
  const { rows } = await query(`SELECT
    (SELECT count(*)::int FROM field_entry WHERE review_status = 'pending') AS pending_entries,
    (SELECT count(*)::int FROM sync_conflict WHERE resolved_at IS NULL) AS open_conflicts,
    (SELECT count(DISTINCT member.user_id)::int
     FROM app_user member
     JOIN field_session session ON session.user_id = member.user_id
     JOIN sync_log sync ON sync.session_id = session.session_id
     WHERE member.role = 'field' AND member.is_active
       AND sync.finished_at >= now() - interval '168 hours'
       AND sync.finished_at <= now()) AS recently_synced_staff`);
  return rows[0];
}

// Field counts only for roles that can act on them (review and resolve);
// a viewer would see work they can't do anything about.
async function loadOverview(role) {
  const showFieldMetrics = hasPermission(role, 'field:review') && hasPermission(role, 'conflicts:resolve');
  // The field metrics already include the review and conflict queues.
  const lines = showFieldMetrics ? OTHER_ACTION_LINES : ACTION_LINES;
  // In parallel so the page waits for the slowest query, not the sum of all three.
  const [goals, actions, metrics] = await Promise.all([
    getKeyResults().catch((err) => {
      console.error('[overview] goals strip hidden:', err.code || err.message);
      return null;
    }),
    getActionItems(role, { lines }).catch((err) => {
      console.error('[overview] action list failed:', err.code || err.message);
      return { items: [], errors: ['the action list'], nothingToDo: false };
    }),
    showFieldMetrics ? getFieldMetrics().catch((err) => {
      console.error('[overview] field metrics failed:', err.code || err.message);
      return null;
    }) : null,
  ]);
  const fieldQueuesAreClear = !showFieldMetrics || (metrics && metrics.pending_entries === 0 && metrics.open_conflicts === 0);
  const showActions = !actions.nothingToDo || fieldQueuesAreClear;
  return { goals, actions, showActions, showFieldMetrics, metrics };
}

module.exports = { loadOverview };
