// One label for every stored status, the same in every admin table.
// Owner: Michael, Dec 2026. Display only: stored values, filters and the
// forms that change a status keep their own wording.
//
// statusLabel('in_conversation') -> 'In conversation'. An unknown value gets its
// first letter capitalised (underscores become spaces), and nothing is logged.
// Available in every view as statusLabel (app.locals, app.js).
// Warnings (Flagged, Overdue, Deadline passed) are chips, not statuses.
const LABELS = Object.freeze({
  // field entries, inquiries' AI, university applications
  pending: 'Pending',
  approved: 'Approved',
  rejected: 'Rejected',
  submitted: 'Submitted',
  withdrawn: 'Withdrawn',
  // newsletters and site content
  draft: 'Draft',
  published: 'Published',
  on_news: 'Published',
  hidden: 'Hidden',
  archived: 'Archived',
  sent: 'Sent',
  // CRM inquiries / contacts
  new: 'New',
  contacted: 'Contacted',
  in_conversation: 'In conversation',   // the client's CRM names (brief)
  partner_donor: 'Partner/Donor',
  closed: 'Closed',
  // projects, businesses, university projects
  active: 'Active',
  paused: 'Paused',
  startup: 'Startup',
  operating: 'Operating',
  open: 'Open',
  funded: 'Funded',
  // staff accounts, newsletter subscribers
  disabled: 'Disabled',
  subscribed: 'Subscribed',
  unsubscribed: 'Unsubscribed',
});

function statusLabel(value) {
  if (value === null || value === undefined || value === '') return '';
  const key = String(value);
  if (Object.prototype.hasOwnProperty.call(LABELS, key)) return LABELS[key];
  const text = key.replace(/_/g, ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

module.exports = { statusLabel, LABELS };
