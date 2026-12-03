// Newsletter subscribers. Owner: Frankie.
//
// A subscriber is a contact with newsletter_opt_in = true and
// unsubscribed_at IS NULL. People join three ways, recorded in
// contact.newsletter_source:
//   'inquiry' the newsletter checkbox on the inquiry form (donor-site)
//   'signup'  the signup box on /news and in the site footer
//   'staff'   added by an Admin or Editor in /admin/newsletters/subscribers,
//             only after ticking "this person asked to receive updates"
//
// Rules:
//   * Contacts are never deleted. Unsubscribing sets unsubscribed_at.
//   * Only the person themselves can undo an unsubscribe (by signing up
//     again). Staff can't re-add someone who unsubscribed.
//   * The public signup never says whether an email was already on the list.
const { query } = require('../db/pool');

const EMAIL_MAX = 254;
const NAME_MAX = 60;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Deliberately simple: one @, something on both sides, a dot in the domain,
// no spaces or angle brackets. SES rejects anything stranger.
const EMAIL_RE = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]+$/;
const SOURCES = ['inquiry', 'signup', 'staff'];

const oneLine = (s) => String(s ?? '').replace(/[\r\n\t]+/g, ' ').trim();

function checkEmail(raw) {
  const email = oneLine(raw).toLowerCase();
  if (!email) return { error: 'Enter your email address.' };
  if (email.length > EMAIL_MAX || !EMAIL_RE.test(email)) return { error: 'Enter a valid email address, like name@example.com.' };
  return { email };
}

// Adds or re-confirms a subscriber.
// Returns { result: 'ok', contactId } or { result: 'unsubscribed' } when staff
// try to add someone who unsubscribed (they must sign up again themselves).
async function subscribe({ email: rawEmail, firstName, source }, db = { query }) {
  if (!SOURCES.includes(source)) throw new Error(`Unknown newsletter source: ${source}`);
  const checked = checkEmail(rawEmail);
  if (checked.error) return { result: 'invalid', error: checked.error };
  const name = oneLine(firstName).slice(0, NAME_MAX) || null;
  const self = source !== 'staff';

  if (!self) {
    const { rows: [existing] } = await db.query(
      'SELECT contact_id, unsubscribed_at FROM contact WHERE email = $1', [checked.email]);
    if (existing && existing.unsubscribed_at) return { result: 'unsubscribed', contactId: existing.contact_id };
  }

  const { rows: [row] } = await db.query(
    `INSERT INTO contact AS existing (email, first_name, newsletter_opt_in, consent_at, newsletter_source)
     VALUES ($1, $2, true, now(), $3)
     ON CONFLICT (email) DO UPDATE SET
       first_name = COALESCE(existing.first_name, EXCLUDED.first_name),
       newsletter_opt_in = true,
       consent_at = now(),
       newsletter_source = COALESCE(existing.newsletter_source, EXCLUDED.newsletter_source),
       unsubscribed_at = CASE WHEN $4 THEN NULL ELSE existing.unsubscribed_at END,
       updated_at = now()
     RETURNING contact_id`,
    [checked.email, name, source, self]);
  return { result: 'ok', contactId: row.contact_id };
}

// From the link in every email. Returns the contact or null (unknown or
// malformed token). Already-unsubscribed people get { already: true }.
async function unsubscribe(token, db = { query }) {
  if (!UUID_RE.test(String(token || ''))) return null;
  const { rows: [c] } = await db.query(
    'SELECT contact_id, email, unsubscribed_at FROM contact WHERE unsubscribe_token = $1', [token.toLowerCase()]);
  if (!c) return null;
  if (c.unsubscribed_at) return { contactId: c.contact_id, email: c.email, already: true };
  await db.query(
    'UPDATE contact SET unsubscribed_at = now(), updated_at = now() WHERE contact_id = $1 AND unsubscribed_at IS NULL',
    [c.contact_id]);
  return { contactId: c.contact_id, email: c.email, already: false };
}

// Is this a real, still-subscribed token? (For the confirm page.)
async function findByToken(token) {
  if (!UUID_RE.test(String(token || ''))) return null;
  const { rows: [c] } = await query(
    'SELECT contact_id, email, unsubscribed_at FROM contact WHERE unsubscribe_token = $1', [token.toLowerCase()]);
  return c || null;
}

// Staff: unsubscribe one person by contact id.
async function unsubscribeById(contactId, db = { query }) {
  const { rows: [c] } = await db.query(
    `UPDATE contact SET unsubscribed_at = now(), updated_at = now()
     WHERE contact_id = $1 AND newsletter_opt_in AND unsubscribed_at IS NULL
     RETURNING contact_id, email`, [contactId]);
  return c || null;
}

// Everyone an issue goes to right now.
async function listActive(db = { query }) {
  const { rows } = await db.query(
    `SELECT contact_id, email, first_name, unsubscribe_token FROM contact
     WHERE newsletter_opt_in AND unsubscribed_at IS NULL ORDER BY contact_id`);
  return rows;
}

// Admin list: current subscribers and people who unsubscribed (so staff can
// see why someone isn't getting emails). Search matches email or name.
async function listForAdmin({ search = '' } = {}) {
  const q = oneLine(search).slice(0, 100);
  const { rows } = await query(
    `SELECT contact_id, email, first_name, last_name, newsletter_source, consent_at, unsubscribed_at, created_at
     FROM contact
     WHERE (newsletter_opt_in OR unsubscribed_at IS NOT NULL)
       AND ($1 = '' OR email ILIKE '%' || $1 || '%' OR concat_ws(' ', first_name, last_name) ILIKE '%' || $1 || '%')
     ORDER BY (unsubscribed_at IS NOT NULL), lower(email)
     LIMIT 1000`, [q.replace(/[\\%_]/g, (c) => `\\${c}`)]);
  const counts = (await query(
    `SELECT count(*) FILTER (WHERE newsletter_opt_in AND unsubscribed_at IS NULL)::int AS active,
            count(*) FILTER (WHERE unsubscribed_at IS NOT NULL)::int AS unsubscribed
     FROM contact`)).rows[0];
  return { rows, counts };
}

// CSV for admins (current subscribers only). Cells that start with = + - @
// are prefixed with ' so a spreadsheet never runs them as formulas.
function toCsv(rows) {
  const cell = (v) => {
    let s = v == null ? '' : v instanceof Date ? v.toISOString() : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const head = ['email', 'first_name', 'last_name', 'joined_via', 'consent_at'];
  const lines = rows.filter((r) => !r.unsubscribed_at)
    .map((r) => [r.email, r.first_name, r.last_name, r.newsletter_source, r.consent_at].map(cell).join(','));
  return `${[head.join(','), ...lines].join('\r\n')}\r\n`;
}

// Staff changes and exports go in the audit log (table_name 'contact').
const audit = ({ userId, action, recordId, details, ip }) => query(
  `INSERT INTO audit_log (user_id, action, table_name, record_id, details, ip_address) VALUES ($1, $2, 'contact', $3, $4, $5)`,
  [userId, action, recordId == null ? null : String(recordId), details, ip || null]);

module.exports = {
  subscribe, unsubscribe, unsubscribeById, findByToken, listActive, listForAdmin, toCsv, checkEmail, audit, SOURCES,
};
