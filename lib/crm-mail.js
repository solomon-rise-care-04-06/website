// Emails from the contact CRM (/admin/inquiries). Owner: Michael.
//
// Every email goes through the SES sender the public inquiry form already
// uses (sendEmail in donor-site/db/inquiries.js: INQUIRY_FROM_EMAIL on SRCA's
// domain, AWS_REGION; local previews get a "preview-..." id and nothing is
// sent). It's not duplicated here. Each email is one email_log row, written
// before sending and marked sent or failed after.
//
//   owner_assigned  to a staff member when an inquiry's owner is set to them by
//                   someone else. A summary and a link, never the message,
//                   email address or phone number.
//   reply           the first reply to the submitter. Drafted (by staff or the
//                   AI, lib/crm-ai.js), edited, and sent ONLY when staff press
//                   Send. Sending sets inquiry.first_response_at.
const { query } = require('../db/pool');
const crm = require('./crm');

// The real sender is loaded on first use (donor-site is an ES module).
// Tests swap it with setSender(); it must return a message id, or undefined
// when the email couldn't be sent (like sendEmail itself, it never throws).
let sender = null;
async function send(email) {
  if (sender) return sender(email);
  const { sendEmail } = await import('../donor-site/db/inquiries.js');
  return sendEmail(email);
}
const setSender = (fn) => { sender = fn; };

const oneLine = (text) => String(text ?? '').replace(/[\r\n]+/g, ' ').trim();
const nameOf = (c) => oneLine([c.first_name, c.last_name].filter(Boolean).join(' ')) || 'Someone';
const dateFormat = new Intl.DateTimeFormat('en-AU', { timeZone: crm.TZ, day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });

async function deliver(emailId, email) {
  const messageId = await send(email).catch(() => undefined);
  if (messageId) {
    await query(`UPDATE email_log SET status = 'sent', sent_at = now(), ses_message_id = $2 WHERE email_id = $1`, [emailId, String(messageId).slice(0, 100)]);
    return true;
  }
  await query(`UPDATE email_log SET status = 'failed' WHERE email_id = $1`, [emailId]);
  return false;
}

// ---------------------------------------------------------------------------
// Owner notification
// ---------------------------------------------------------------------------
// Link base for emails: ADMIN_BASE_URL (e.g. https://solomonrisecare.com), or
// the address the saving request came to.
const linkBase = (requestOrigin) => String(process.env.ADMIN_BASE_URL || requestOrigin || '').replace(/\/+$/, '');

function ownerEmail({ inquiry: i, savedBy, link }) {
  const subject = oneLine(`You've been assigned: ${nameOf(i)} (${crm.TYPES[i.inquiry_type]})`).slice(0, 150);
  const lines = [
    `${savedBy} made you the owner of this contact inquiry.`,
    '',
    `Type: ${crm.TYPES[i.inquiry_type]}`,
    i.organization ? `Organization: ${oneLine(i.organization)}` : null,
    `Region: ${[i.state_region, i.country_code && i.country_code.trim()].filter(Boolean).join(', ') || 'Not given'}`,
    `Pillars: ${i.pillars.length ? i.pillars.join(', ') : 'None chosen'}`,
    `Received: ${dateFormat.format(new Date(i.submitted_at))} (Honiara time)`,
    i.first_response_at ? 'Status: already responded' : `Waiting: ${i.waiting_days} business day${i.waiting_days === 1 ? '' : 's'}${i.needs_reply ? ' (needs a reply)' : ''}`,
    '',
    `Open it: ${link}`,
    '',
    'The message and contact details are on that page (staff sign-in needed).',
  ];
  return { subject, body: lines.filter((l) => l !== null).join('\n') };
}

// Returns { skipped } (no owner, or you assigned yourself), or { sent: bool }.
async function notifyOwner({ inquiryId, ownerId, byUserId, requestOrigin }) {
  if (!ownerId || Number(ownerId) === Number(byUserId)) return { skipped: true };
  const { rows: [owner] } = await query(`SELECT email FROM app_user WHERE user_id = $1 AND is_active`, [ownerId]);
  const { rows: [by] } = await query(`SELECT full_name FROM app_user WHERE user_id = $1`, [byUserId]);
  const record = await crm.getRecord(inquiryId);
  if (!owner || !record) return { skipped: true };
  const { subject, body } = ownerEmail({ inquiry: record.inquiry, savedBy: by ? by.full_name : 'A staff member', link: `${linkBase(requestOrigin)}/admin/inquiries/${inquiryId}` });
  const { rows: [log] } = await query(
    `INSERT INTO email_log (template, to_address, contact_id, inquiry_id, subject, body_text, sent_by, status)
     VALUES ('owner_assigned', $1, $2, $3, $4, $5, $6, 'approved') RETURNING email_id`,
    [owner.email, record.inquiry.contact_id, inquiryId, subject, body, byUserId]);
  const sent = await deliver(log.email_id, { to: owner.email, subject, body, label: 'owner notification' });
  return { sent, emailId: log.email_id };
}

// ---------------------------------------------------------------------------
// Replies to the submitter
// ---------------------------------------------------------------------------
const REPLY_SUBJECT = 'Your inquiry to Solomon Rise and Care';
const BODY_MAX = 10000;

// The reply being written for this inquiry: the newest unsent (draft or
// failed) 'reply' row, or null.
async function currentDraft(inquiryId) {
  const { rows: [d] } = await query(
    `SELECT email_id, subject, body_text, status, ai_drafted FROM email_log
      WHERE inquiry_id = $1 AND template = 'reply' AND status IN ('draft', 'failed')
      ORDER BY email_id DESC LIMIT 1`, [inquiryId]);
  return d || null;
}

function checkReply({ subject, body }) {
  const s = oneLine(subject || REPLY_SUBJECT).slice(0, 150);
  const b = typeof body === 'string' ? body.replace(/\r\n/g, '\n').trim() : '';
  if (!b) return { error: 'Write the reply first.' };
  if (b.length > BODY_MAX) return { error: `Keep the reply under ${BODY_MAX.toLocaleString('en')} characters.` };
  return { subject: s, body: b };
}

// Saves the text into the current draft row (or a new one). aiDrafted is set
// only by lib/crm-ai.js; staff edits keep the flag of the draft they edit.
async function saveDraft({ inquiryId, subject, body, aiDrafted = null, db = { query } }) {
  const { rows: [c] } = await db.query(
    `SELECT c.contact_id, c.email FROM inquiry i JOIN contact c USING (contact_id) WHERE i.inquiry_id = $1`, [inquiryId]);
  if (!c) return { ok: false, notFound: true };
  const draft = await currentDraft(inquiryId);
  if (draft) {
    await db.query(
      `UPDATE email_log SET subject = $2, body_text = $3, to_address = $4, status = 'draft',
              ai_drafted = COALESCE($5, ai_drafted) WHERE email_id = $1`,
      [draft.email_id, subject, body, c.email, aiDrafted]);
    return { ok: true, emailId: draft.email_id, to: c.email };
  }
  const { rows: [row] } = await db.query(
    `INSERT INTO email_log (template, to_address, contact_id, inquiry_id, subject, body_text, status, ai_drafted)
     VALUES ('reply', $1, $2, $3, $4, $5, 'draft', $6) RETURNING email_id`,
    [c.email, c.contact_id, inquiryId, subject, body, Boolean(aiDrafted)]);
  return { ok: true, emailId: row.email_id, to: c.email };
}

async function saveReplyDraft({ inquiryId, userId, subject, body, ip }) {
  const v = checkReply({ subject, body });
  if (v.error) return { ok: false, error: v.error };
  const out = await saveDraft({ inquiryId, subject: v.subject, body: v.body });
  if (out.ok) await audit({ userId, action: 'crm_reply_draft', recordId: out.emailId, details: { inquiry_id: inquiryId }, ip });
  return out;
}

// Only ever called from the Send button's POST.
async function sendReply({ inquiryId, userId, subject, body, ip }) {
  const v = checkReply({ subject, body });
  if (v.error) return { ok: false, error: v.error };
  const saved = await saveDraft({ inquiryId, subject: v.subject, body: v.body });
  if (!saved.ok) return saved;
  await query(`UPDATE email_log SET sent_by = $2, approved_by = $2, approved_at = now(), status = 'approved' WHERE email_id = $1`, [saved.emailId, userId]);
  const sent = await deliver(saved.emailId, {
    to: saved.to, replyTo: process.env.INQUIRY_REPLY_TO_EMAIL, subject: v.subject, body: v.body, label: 'staff reply',
  });
  await audit({ userId, action: 'crm_reply_send', recordId: saved.emailId, details: { inquiry_id: inquiryId, sent }, ip });
  if (!sent) return { ok: false, error: 'Couldn’t send the reply. Nothing reached them; your text is kept below. Try again, or copy it into your own email.' };
  await query(`UPDATE inquiry SET first_response_at = COALESCE(first_response_at, now()) WHERE inquiry_id = $1`, [inquiryId]);
  return { ok: true, to: saved.to };
}

const audit = ({ userId, action, recordId, details, ip }) => query(
  `INSERT INTO audit_log (user_id, action, table_name, record_id, details, ip_address) VALUES ($1, $2, 'email_log', $3, $4, $5)`,
  [userId, action, recordId == null ? null : String(recordId), details, ip || null]);

module.exports = {
  setSender, notifyOwner, ownerEmail, linkBase, currentDraft, saveDraft, saveReplyDraft, sendReply, REPLY_SUBJECT,
};
