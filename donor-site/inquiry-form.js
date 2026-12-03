import { escapeHtml } from './impact-map.js';

const inquiryTypes = {
  donor: 'Giving',
  funder: 'Funding',
  university: 'University partnership',
  business: 'Business partnership',
  volunteer_mentor: 'Volunteer or mentor',
  other: 'Other',
};
const contactKinds = { individual: 'Individual', organization: 'Organization' };
const givingRanges = {
  under_1000: 'Under $1,000',
  '1000_4999': '$1,000–$4,999',
  '5000_9999': '$5,000–$9,999',
  '10000_plus': '$10,000 or more',
  undecided: 'Undecided',
};
const pillars = { education: 'Education', 'basic-needs': 'Basic needs', 'job-creation': 'Job creation' };
const supportTypes = {
  funding: 'Funding', student_projects: 'Student projects', mentoring: 'Mentoring',
  expertise: 'Expertise', in_kind: 'In-kind support',
};

// Build the country list from the runtime's region names. Intl still names
// retired codes (DY = Benin, UK = United Kingdom, ...), which showed up as
// duplicates, so keep only codes that are already canonical. Also drop
// groupings and placeholders that aren't countries.
const regionNames = new Intl.DisplayNames(['en'], { type: 'region', fallback: 'none' });
const notCountries = new Set(['EU', 'EZ', 'UN', 'QO', 'XA', 'XB', 'ZZ']);
const isCanonical = code => Intl.getCanonicalLocales(`und-${code}`)[0] === `und-${code}`;
const countries = [];
for (let a = 65; a <= 90; a++) {
  for (let b = 65; b <= 90; b++) {
    const code = String.fromCharCode(a, b);
    const name = regionNames.of(code);
    if (name && !notCountries.has(code) && isCanonical(code)) countries.push([code, name]);
  }
}
countries.sort((a, b) => a[1].localeCompare(b[1]));
const countryCodes = new Set(countries.map(([code]) => code));

const textValue = (value, max = 5000) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const choices = value => [...new Set((Array.isArray(value) ? value : [value]).filter(item => typeof item === 'string'))];

// Human-readable labels for staff emails (codes are what the database stores).
export function inquiryLabels(values) {
  const country = countries.find(([code]) => code === values.country);
  return {
    inquiryType: inquiryTypes[values.inquiryType] ?? values.inquiryType,
    country: country ? country[1] : values.country,
    pillars: values.pillar.map((value) => pillars[value] ?? value),
    support: values.support.map((value) => supportTypes[value] ?? value),
    givingRange: values.giving_range ? givingRanges[values.giving_range] ?? values.giving_range : '',
  };
}

export function validateInquiry(body) {
  const errors = [];
  const values = {};
  function field(name, label, limit, required = false) {
    const value = textValue(body[name], limit + 1);
    if ((required && !value) || value.length > limit || value.includes('\0')) {
      errors.push(`${label} ${required && !value ? 'is required.' : `must be at most ${limit} characters and contain valid text.`}`);
    }
    values[name] = value;
    return value;
  }
  field('first_name', 'First name', 60, true);
  field('last_name', 'Last name', 60);
  const email = field('email', 'Email', 254, true);
  if (email && !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/i.test(email)) {
    errors.push('Enter a valid email address.');
  }
  field('phone', 'Phone', 30);
  field('state', 'State or region', 50);
  field('message', 'Message', 4000, true);
  values.inquiryType = textValue(body.inquiryType, 40);
  if (!Object.hasOwn(inquiryTypes, values.inquiryType)) errors.push('Choose an inquiry type.');
  values.contact_kind = textValue(body.contact_kind, 40);
  if (!Object.hasOwn(contactKinds, values.contact_kind)) errors.push('Choose individual or organization.');
  values.country = textValue(body.country, 10);
  if (!countryCodes.has(values.country)) errors.push('Choose a country.');
  if (values.contact_kind === 'organization') {
    field('organization', 'Organization', 150, true);
    field('role', 'Your role', 100, true);
  }
  if (['donor', 'funder'].includes(values.inquiryType)) {
    values.giving_range = textValue(body.giving_range, 20);
    if (!Object.hasOwn(givingRanges, values.giving_range)) errors.push('Choose a giving range.');
  }
  if (values.inquiryType === 'university') field('university_program', 'University and program', 150, true);
  values.pillar = choices(body.pillar);
  if (values.pillar.some(value => !Object.hasOwn(pillars, value))) errors.push('Choose a listed pillar.');
  values.support = choices(body.support);
  if (values.support.some(value => !Object.hasOwn(supportTypes, value))) errors.push('Choose a listed support type.');
  values.consent = body.consent === 'on';
  if (!values.consent) errors.push('Agree to be contacted so the team can respond to your inquiry.');
  values.newsletter_opt_in = body.newsletter_opt_in === 'on';
  const path = textValue(body.source_page, 201);
  values.source_page = /^\/(?!\/)[a-z0-9/_-]{0,199}$/i.test(path) ? path : '/contact';
  return { errors, values };
}

function renderOptions(items, current) {
  return items.map(([value, label]) =>
    `<option value="${escapeHtml(value)}"${value === current ? ' selected' : ''}>${escapeHtml(label)}</option>`
  ).join('');
}

function renderCheckboxes(items, name, current) {
  return Object.entries(items).map(([value, label]) =>
    `<label><input type="checkbox" name="${name}" value="${value}"${current?.includes(value) ? ' checked' : ''}> ${label}</label>`
  ).join('');
}

export function renderContact(content, { values = {}, errors = [], sent = false, available }) {
  let inquiryStatus = '';
  if (sent) {
    // After a successful submit the form is hidden and this panel takes its
    // place, so the visitor can't miss the confirmation or think the blank
    // form means nothing happened (and resubmit). tabindex lets the #inquiry
    // jump land on it for screen-reader and keyboard users.
    inquiryStatus = `<div class="srca-notice inquiry-success" role="status" tabindex="-1">
      <h3>Thank you! We received your inquiry.</h3>
      <p>A confirmation email is on its way to the address you entered. If you don’t see it in a few minutes, check your spam folder.</p>
      <p>The Solomon Rise and Care team will review your message and reply by email.</p>
      <p><a class="srca-button srca-button--secondary" href="/contact">Back to contact options</a></p>
    </div>`;
  } else if (errors.length) {
    inquiryStatus = `<div role="alert"><p>We couldn’t submit your inquiry.</p><ul>${
      errors.map(error => `<li>${escapeHtml(error)}</li>`).join('')
    }</ul></div>`;
  } else if (!available) {
    inquiryStatus = '<p>Online inquiries are temporarily unavailable. Please contact the Honiara office using the details below.</p>';
  }
  const markup = {
    inquiryStatus,
    inquiryOptions: renderOptions(Object.entries(inquiryTypes), values.inquiryType),
    contactKindOptions: renderOptions(Object.entries(contactKinds), values.contact_kind),
    givingRangeOptions: renderOptions(Object.entries(givingRanges), values.giving_range),
    countries: renderOptions(countries, values.country),
    pillars: renderCheckboxes(pillars, 'pillar', values.pillar),
    supportTypes: renderCheckboxes(supportTypes, 'support', values.support),
    consentChecked: values.consent ? 'checked' : '',
    newsletterChecked: values.newsletter_opt_in ? 'checked' : '',
    formDisabled: available ? '' : 'disabled',
    formHidden: sent ? 'hidden' : '',
    source_page: escapeHtml(values.source_page || '/contact'),
  };
  return content.replace(/\{\{(\w+)\}\}/g, (_, key) =>
    Object.hasOwn(markup, key) ? markup[key] : escapeHtml(Object.hasOwn(values, key) ? values[key] : '')
  );
}
