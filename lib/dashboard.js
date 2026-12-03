// "Needs action today" on the staff Overview (/admin). Owner: Michael.
// Heidi's GET /admin handler (routes/admin.js) only calls getActionItems()
// and hands the result to views/admin/overview-actions.ejs.
//
// Why a list and not cards: the old Overview repeated the navigation as tool
// cards and showed totals nobody could act on. Each line here is one job
// with one link, and a line with nothing to do is hidden, so an empty list
// really means "nothing to do".
//
// Each line is shown only to roles with the permission that the linked page
// needs to ACT on it (middleware/permissions.js), e.g. a viewer can read the
// review queue but can't approve, so they don't get "entries waiting for
// review" as a job. Hiding a line is not security: every linked route checks
// its own permission.

const { query } = require('../db/pool');
const { hasPermission } = require('../middleware/permissions');
const crm = require('./crm');
const university = require('./university');

// Order = the order on the page: field work first (it blocks the public
// numbers), then supporters, then the newsletter, then university.
const ACTION_LINES = Object.freeze([
  {
    key: 'review',
    label: 'Field entries waiting for review',
    href: '/admin/review?status=pending',
    permission: 'field:review',
    count: async () => (await query(`SELECT count(*)::int AS n FROM field_entry WHERE review_status = 'pending'`)).rows[0].n,
  },
  {
    key: 'conflicts',
    label: 'Open sync conflicts',
    href: '/admin/conflicts',
    permission: 'conflicts:resolve',
    count: async () => (await query(`SELECT count(*)::int AS n FROM sync_conflict WHERE resolved_at IS NULL`)).rows[0].n,
  },
  {
    // The 5-business-day rule is lib/crm.js's (countNeedsReply), not a copy,
    // and the link uses the same filter as the "Needs a reply" checkbox on
    // the inquiries page, so the count and the list always match.
    key: 'inquiries',
    label: `Inquiries with no staff reply after ${crm.REPLY_AFTER_DAYS} business days`,
    href: '/admin/inquiries?needs_reply=1',
    permission: 'crm:read',
    count: () => crm.countNeedsReply(),
  },
  {
    key: 'newsletters',
    label: 'Newsletter drafts waiting for approval',
    href: '/admin/newsletters',
    permission: 'supporter-drafts:read',
    count: async () => (await query(`SELECT count(*)::int AS n FROM newsletter WHERE status = 'draft'`)).rows[0].n,
  },
  {
    // lib/university.js already counts these per project (listProjects:
    // to_review = applications still 'submitted', i.e. not yet scored and
    // decided), in one grouped query, so this reuses it instead of adding a
    // new query. Shown with projects:edit because scoring needs it.
    key: 'university',
    label: 'University applications waiting for review',
    href: '/admin/projects/university',
    permission: 'projects:edit',
    count: async () => (await university.listProjects()).reduce((n, p) => n + (p.to_review || 0), 0),
  },
]);

// Returns { items, errors, nothingToDo }:
//   items       [{ key, label, href, count }] with count > 0, in page order
//   errors      labels whose count could not be loaded (shown as one short
//               line, so one broken query never turns the Overview into an
//               error page)
//   nothingToDo true when there are no items and no errors
// `lines` is for tests (fake counters); the app uses ACTION_LINES.
async function getActionItems(role, { lines = ACTION_LINES } = {}) {
  const mine = lines.filter((line) => hasPermission(role, line.permission));
  const results = await Promise.allSettled(mine.map((line) => line.count()));
  const items = [];
  const errors = [];
  results.forEach((r, i) => {
    const line = mine[i];
    if (r.status === 'rejected') {
      console.error(`[dashboard] could not count "${line.key}":`, r.reason?.code || r.reason?.message);
      errors.push(line.label);
    } else if (Number(r.value) > 0) {
      items.push({ key: line.key, label: line.label, href: line.href, count: Number(r.value) });
    }
  });
  return { items, errors, nothingToDo: !items.length && !errors.length };
}

module.exports = { ACTION_LINES, getActionItems };
