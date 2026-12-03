// Data for the staff Overview (/admin), so Heidi's handler in routes/admin.js
// stays one call. Owner: Michael.
//
// Two parts, loaded side by side, each failing on its own:
//   goals    the two KRs for the Goals strip (lib/okr.js). If the OKR views
//            are missing (007 not run yet) or the query fails, goals is null
//            and the strip is not shown: the Overview must never break or
//            wait on the goals.
//   actions  "Needs action today" (lib/dashboard.js). getActionItems already
//            reports a failed count as an error line; the catch here is only
//            for something unexpected, and shows the same kind of line.
const { getKeyResults } = require('./okr');
const { getActionItems } = require('./dashboard');

async function loadOverview(role) {
  const [goals, actions] = await Promise.all([
    getKeyResults().catch((err) => {
      console.error('[overview] goals strip hidden:', err.code || err.message);
      return null;
    }),
    getActionItems(role).catch((err) => {
      console.error('[overview] action list failed:', err.code || err.message);
      return { items: [], errors: ['the action list'], nothingToDo: false };
    }),
  ]);
  return { goals, actions };
}

module.exports = { loadOverview };
