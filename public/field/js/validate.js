// Entry validation on the phone (plan §4 "Validation"). The server checks
// the same rules again in Phase 2; the phone checks first so the agent sees
// problems while the person is still standing in front of them.
//
// Pure functions with no DOM access, so they can be unit-tested in Node
// (test/field-validate.test.js). Returns { fieldId: message }; empty = OK.

export const ENTRY_TYPES = {
  visit: 'Visit',
  people_served: 'People served',
  business_metrics: 'Business numbers',
  story: 'Story',
};
export const MAX_PHOTOS = 5;
export const REVENUE_CONFIRM_SBD = 1_000_000;

const METRIC_FIELDS = ['employee_count', 'hours_worked', 'revenue_sbd', 'cogs_sbd', 'wages_sbd', 'other_costs_sbd'];

// "Today" in the phone's own timezone as YYYY-MM-DD. toISOString() would
// use UTC, and Honiara is UTC+11: before 11 am local time it would still be
// "yesterday" and an entry made this morning would look like it's from the
// future.
export function localToday(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

const isBlank = (v) => v === undefined || v === null || String(v).trim() === '';
const isNonNegNumber = (v) => !isBlank(v) && Number.isFinite(Number(v)) && Number(v) >= 0;

export function validateEntry(entry, { today = localToday(), photos = [] } = {}) {
  const errors = {};
  if (!ENTRY_TYPES[entry.entry_type]) errors['f-type'] = 'Choose what kind of entry this is.';
  // Exactly one place (schema CHECK entry_project_or_business).
  if (!entry.project_id === !entry.business_id) errors['f-place'] = 'Choose one project or business.';

  if (isBlank(entry.entry_date)) errors['f-date'] = 'Enter the date.';
  else if (entry.entry_date > today) errors['f-date'] = 'The date can’t be in the future.';

  if (entry.entry_type === 'visit' && !isBlank(entry.people_served) && !isNonNegNumber(entry.people_served)) {
    errors['f-people'] = 'People present must be 0 or more.';
  }
  if (entry.entry_type === 'people_served') {
    if (isBlank(entry.people_served)) errors['f-people'] = 'Enter how many people were served.';
    else if (!isNonNegNumber(entry.people_served) || !Number.isInteger(Number(entry.people_served))) {
      errors['f-people'] = 'Enter a whole number, 0 or more.';
    }
  }

  if (entry.entry_type === 'business_metrics') {
    if (!entry.business_id) errors['f-place'] = 'Choose the business these numbers are for (not just the project).';
    const m = entry.metrics || {};
    if (isBlank(m.reporting_month)) errors['f-month'] = 'Choose the month these numbers cover.';
    else if (m.reporting_month > today.slice(0, 7) + '-01') errors['f-month'] = 'The month can’t be in the future.';
    for (const key of METRIC_FIELDS) {
      if (!isBlank(m[key]) && !isNonNegNumber(m[key])) errors[`f-${key}`] = 'Must be a number, 0 or more.';
    }
    if (!isBlank(m.employee_count) && !Number.isInteger(Number(m.employee_count))) {
      errors['f-employee_count'] = 'Enter a whole number of people.';
    }
  }

  if (entry.entry_type === 'story') {
    const s = entry.story || {};
    if (isBlank(s.title)) errors['f-story-title'] = 'Give the story a title.';
    else if (s.title.length > 120) errors['f-story-title'] = 'Keep the title under 120 characters.';
    if (isBlank(s.body)) errors['f-story-body'] = 'Write the story.';
  }

  if (photos.length > MAX_PHOTOS) errors['f-photos'] = `At most ${MAX_PHOTOS} photos per entry.`;
  photos.forEach((p, i) => {
    if (isBlank(p.alt_text)) errors[`f-photo-${i}-caption`] = 'Add a one-line caption (it describes the photo for people who can’t see it).';
    if (p.has_people === undefined || p.has_people === null) errors[`f-photo-${i}-people`] = 'Answer: are there people in this photo?';
    else if (p.has_people && !(p.consent_ids || []).length) errors[`f-photo-${i}-people`] = 'Add the consent of each person in the photo, or answer No.';
  });

  return errors;
}

// Not an error, a "are you sure?" (plan §4): huge revenue is usually a typo
// (an extra zero), but could be real for a big month.
export function needsRevenueConfirm(entry) {
  return entry.entry_type === 'business_metrics' && Number(entry.metrics?.revenue_sbd) > REVENUE_CONFIRM_SBD;
}

export function validateConsent(c) {
  const errors = {};
  if (isBlank(c.person_name)) errors['c-name'] = 'Enter the person’s name.';
  if (!['verbal', 'signed_paper', 'thumbprint'].includes(c.method)) errors['c-method'] = 'Choose how consent was given.';
  if (c.is_minor && isBlank(c.guardian_name)) errors['c-guardian'] = 'A child needs a parent or guardian’s consent. Enter their name.';
  return errors;
}
