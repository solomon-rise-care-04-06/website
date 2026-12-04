// What each alert rule means to staff, in one place. Owner: Michael.
// Keys match alert_rule.rule_key (db/srca-website-schema.sql; the entry
// rules are raised by lib/alerts.js, unchanged). Staff never see a raw
// rule_key: an unknown key falls back to a plain "Needs a check".
//
//   title   a few words for the reason
//   action  what to do about it (shown on the entry page, under the alert's
//           own message, so it doesn't repeat what the message says)
const RULES = Object.freeze({
  entry_gps_far: {
    title: 'Location far from the place',
    action: 'GPS is more than 5 km from the business or project. Check the location, or ask the field agent where they were.',
  },
  revenue_spike: {
    title: 'Revenue jumped',
    action: 'Check the number with the field agent before approving.',
  },
  duplicate_photo: {
    title: 'Same photo as another entry',
    action: 'Check it isn’t reused, and remove it if it doesn’t belong here.',
  },
  photo_missing_consent: {
    title: 'Photo of people without consent',
    action: 'Remove the photo, or ask the field agent to record consent.',
  },
  minor_no_guardian: {
    title: 'Child’s consent has no guardian',
    action: 'Consent for a child needs a parent or guardian’s name. Ask the field agent to add it.',
  },
  unresolved_conflict: {
    title: 'Two versions of this entry',
    action: 'Two phones sent different versions. Open the conflict and choose which to keep before approving.',
  },
  review_queue_stale: {
    title: 'Waiting a long time',
    action: 'This entry has waited more than 3 days for review.',
  },
  field_staff_inactive: {
    title: 'Field agent inactive',
    action: 'The field agent has sent nothing in 21 days.',
  },
  overdue_inquiry: {
    title: 'Inquiry not answered',
    action: 'No one has replied in 5 business days.',
  },
});
const FALLBACK = { title: 'Needs a check', action: null };

const labelFor = (ruleKey) => RULES[ruleKey] || FALLBACK;

// One entry's flags -> what the list chip and the entry page show.
//   level    'red' (any serious alert or an open conflict), 'yellow', or null
//   count    number of checks; an open conflict counts once, even when it
//            also has an unresolved_conflict alert
//   serious  how many of them are red
//   label    screen-reader text, e.g. "Flagged: 2 checks, 1 serious"
//   tooltip  the plain messages, one per line (the chip's title attribute)
//   reasons  [{ severity, title, message, action }] for the entry page
function flagSummary(alerts = [], hasOpenConflict = false) {
  const reasons = alerts.map((a) => ({
    severity: a.severity === 'red' ? 'red' : 'yellow',
    title: labelFor(a.rule_key).title,
    message: a.message || null,
    action: labelFor(a.rule_key).action,
    conflict: a.rule_key === 'unresolved_conflict',
  }));
  if (hasOpenConflict && !reasons.some((r) => r.conflict)) {
    reasons.unshift({ severity: 'red', ...RULES.unresolved_conflict, message: 'A sync conflict on this entry is waiting for a decision.', conflict: true });
  }
  const count = reasons.length;
  if (!count) return { level: null, count: 0, serious: 0, label: 'Not flagged', tooltip: '', reasons };
  const serious = reasons.filter((r) => r.severity === 'red').length;
  const level = serious ? 'red' : 'yellow';
  const label = `Flagged: ${count} ${count === 1 ? 'check' : 'checks'}${serious ? `, ${serious} serious` : ''}`;
  const tooltip = reasons.map((r) => r.message || r.title).join('\n');
  return { level, count, serious, label, tooltip, reasons };
}

module.exports = { RULES, labelFor, flagSummary };
