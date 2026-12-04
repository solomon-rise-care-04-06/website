// IS 403 (external API): saves a public inquiry, then emails a receipt to the
// submitter and an alert to staff through Amazon SES. Main decision: the
// inquiry and its email_log rows are saved first, in one transaction, and the
// emails are sent after. If SES is down the inquiry is never lost; the log row
// is just marked failed, so staff can see which emails didn't go out.
import { randomUUID } from 'node:crypto';
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import { createPool } from './connection.js';
import { inquiryLabels } from '../inquiry-form.js';

const {
  DATABASE_URL, INQUIRY_DATABASE_URL, INQUIRY_FROM_EMAIL, INQUIRY_REPLY_TO_EMAIL, INQUIRY_STAFF_EMAIL,
  AWS_REGION, NODE_ENV,
} = process.env;
const connectionString = INQUIRY_DATABASE_URL || (NODE_ENV !== 'production' ? DATABASE_URL : undefined);
const hostname = connectionString && new URL(connectionString).hostname;
const isLocalDatabase = ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
const inquiryConnection = (INQUIRY_DATABASE_URL || isLocalDatabase) && { connectionString };
const pool = createPool(inquiryConnection, 'inquiry', { max: 4 });
export const inquiriesAvailable = Boolean(pool);

// Local previews record a receipt in the local database without contacting SES.
const previewEmail = NODE_ENV !== 'production' && isLocalDatabase;
// No access keys here: on Beanstalk the AWS SDK gets short-lived credentials
// from the instance role. maxAttempts 1 plus the 5-second timeout in sendEmail
// keep a slow SES from holding the visitor's form submission open.
const ses = !previewEmail && INQUIRY_FROM_EMAIL && AWS_REGION
  ? new SESv2Client({ region: AWS_REGION, maxAttempts: 1 })
  : null;
const receiptSubject = 'We received your inquiry';
const receiptBody = 'Thank you for contacting Solomon Rise and Care. We received your inquiry, and our team will review it.';

// Staff notification (brief: "notify the assigned staff member by email").
// New inquiries have no owner yet, so the alert goes to the shared staff
// address (INQUIRY_STAFF_EMAIL), which forwards to the team. Plain text only,
// and newlines are stripped from header fields so a submitted name can't
// inject extra headers.
const oneLine = (text) => String(text ?? '').replace(/[\r\n]+/g, ' ').trim();
function staffAlert(values) {
  const name = oneLine([values.first_name, values.last_name].filter(Boolean).join(' '));
  const labels = inquiryLabels(values);
  const subject = oneLine(`New inquiry (${labels.inquiryType}): ${name}`).slice(0, 150);
  const lines = [
    'A new inquiry was submitted on solomonrisecare.com.',
    '',
    `Name: ${name}`,
    `Email: ${values.email}`,
    values.phone ? `Phone: ${values.phone}` : null,
    `Inquiry type: ${labels.inquiryType}`,
    values.contact_kind === 'organization' ? `Organization: ${values.organization} (${values.role})` : null,
    `Country: ${labels.country}${values.state ? `, ${values.state}` : ''}`,
    `Pillars: ${labels.pillars.join(', ')}`,
    `Support: ${labels.support.join(', ')}`,
    labels.givingRange ? `Giving range: ${labels.givingRange}` : null,
    values.university_program ? `University and program: ${values.university_program}` : null,
    '',
    'Message:',
    values.message,
    '',
    'Reply to this email to answer the submitter directly.',
  ];
  return { subject, body: lines.filter((line) => line !== null).join('\n') };
}

async function findOrganization(client, name, country) {
  // The existing schema allows multiple organizations with the same name.
  await client.query("SELECT pg_advisory_xact_lock(hashtext(lower($1)), hashtext($2))", [name, country]);
  const { rows: [existing] } = await client.query(
    'SELECT org_id FROM public.organization WHERE lower(name) = lower($1) AND country_code = $2 ORDER BY org_id LIMIT 1',
    [name, country]
  );
  if (existing) return existing.org_id;
  const { rows: [created] } = await client.query(
    'INSERT INTO public.organization (name, country_code) VALUES ($1, $2) RETURNING org_id',
    [name, country]
  );
  return created.org_id;
}

export async function saveInquiry(values) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows: [contact] } = await client.query(`
      INSERT INTO public.contact AS existing
        (email, first_name, last_name, phone, role_title, country_code, state_region, contact_type,
         consent_to_contact, consent_at, newsletter_opt_in, newsletter_source)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true, now(), $9, CASE WHEN $9 THEN 'inquiry' END)
      ON CONFLICT (email) DO UPDATE SET
        first_name = coalesce(existing.first_name, EXCLUDED.first_name),
        last_name = coalesce(existing.last_name, EXCLUDED.last_name),
        phone = coalesce(existing.phone, EXCLUDED.phone),
        role_title = coalesce(existing.role_title, EXCLUDED.role_title),
        country_code = coalesce(existing.country_code, EXCLUDED.country_code),
        state_region = coalesce(existing.state_region, EXCLUDED.state_region),
        contact_type = coalesce(existing.contact_type, EXCLUDED.contact_type),
        consent_to_contact = true,
        consent_at = now(),
        newsletter_opt_in = CASE WHEN existing.unsubscribed_at IS NULL
          THEN existing.newsletter_opt_in OR EXCLUDED.newsletter_opt_in ELSE existing.newsletter_opt_in END,
        newsletter_source = COALESCE(existing.newsletter_source,
          CASE WHEN existing.unsubscribed_at IS NULL THEN EXCLUDED.newsletter_source END),
        updated_at = now()
      RETURNING contact_id, org_id
    `, [values.email, values.first_name, values.last_name || null, values.phone || null,
      values.contact_kind === 'organization' ? values.role : null, values.country, values.state || null,
      values.inquiryType, values.newsletter_opt_in]);

    if (values.contact_kind === 'organization' && !contact.org_id) {
      const organizationId = await findOrganization(client, values.organization, values.country);
      await client.query('UPDATE public.contact SET org_id = $1 WHERE contact_id = $2', [organizationId, contact.contact_id]);
    }

    const { rows: [inquiry] } = await client.query(`
      INSERT INTO public.inquiry (contact_id, inquiry_type, giving_range, university_program, message, source_page)
      VALUES ($1, $2, $3, $4, $5, $6) RETURNING inquiry_id
    `, [contact.contact_id, values.inquiryType, values.giving_range || null, values.university_program || null,
      values.message, values.source_page]);
    const { inquiry_id: inquiryId } = inquiry;
    const pillarLinks = await client.query(`
      INSERT INTO public.inquiry_pillar (inquiry_id, pillar_id)
      SELECT $1, pillar_id FROM public.pillar WHERE slug = ANY($2::text[])
    `, [inquiryId, values.pillar]);
    const supportLinks = await client.query(`
      INSERT INTO public.inquiry_support_type (inquiry_id, support_type_id)
      SELECT $1, support_type_id FROM public.support_type WHERE name = ANY($2::text[])
    `, [inquiryId, values.support]);
    if (pillarLinks.rowCount !== values.pillar.length || supportLinks.rowCount !== values.support.length) {
      throw new Error('Missing inquiry reference data');
    }
    const { rows: [receipt] } = await client.query(`
      INSERT INTO public.email_log (template, to_address, contact_id, inquiry_id, subject, body_text)
      VALUES ('auto_reply', $1, $2, $3, $4, $5) RETURNING email_id
    `, [values.email, contact.contact_id, inquiryId, receiptSubject, receiptBody]);

    let alert = null;
    if (INQUIRY_STAFF_EMAIL) {
      const { subject, body } = staffAlert(values);
      const { rows: [logged] } = await client.query(`
        INSERT INTO public.email_log (template, to_address, contact_id, inquiry_id, subject, body_text)
        VALUES ('owner_alert', $1, $2, $3, $4, $5) RETURNING email_id
      `, [INQUIRY_STAFF_EMAIL, contact.contact_id, inquiryId, subject, body]);
      alert = { emailId: logged.email_id, subject, body };
    }

    await client.query('COMMIT');
    return { inquiryId, emailId: receipt.email_id, email: values.email, alert };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

// Sends one email through SES. Returns the SES message id, or undefined if
// it could not be sent (the caller marks the log row failed). Also used by
// the staff CRM (lib/crm-mail.js) and the newsletter (lib/newsletter.js
// sendIssue), so every email leaves through this one sender.
//
// Optional, for the newsletter (existing callers don't pass them):
//   html     an HTML version alongside the plain-text body
//   headers  extra headers, e.g. List-Unsubscribe: { 'List-Unsubscribe': '<https://...>' }
//   from     NEWSLETTER_FROM_EMAIL. Any other value is ignored and
//            INQUIRY_FROM_EMAIL is used, because the Beanstalk role's IAM
//            policy only allows those addresses as senders.
export async function sendEmail({ to, replyTo, subject, body, label, html, headers, from }) {
  try {
    if (previewEmail) return `preview-${randomUUID()}`;
    if (!ses) {
      console.error('Inquiry emails need INQUIRY_FROM_EMAIL and AWS_REGION.');
      return undefined;
    }
    const sender = from && from === process.env.NEWSLETTER_FROM_EMAIL ? from : INQUIRY_FROM_EMAIL;
    const extraHeaders = Object.entries(headers || {})
      .map(([Name, Value]) => ({ Name, Value: oneLine(Value) }))
      .filter((h) => h.Value);
    const response = await ses.send(new SendEmailCommand({
      FromEmailAddress: sender,
      Destination: { ToAddresses: [to] },
      ReplyToAddresses: replyTo ? [replyTo] : undefined,
      Content: { Simple: {
        Subject: { Data: oneLine(subject), Charset: 'UTF-8' },
        Body: {
          Text: { Data: body, Charset: 'UTF-8' },
          ...(html ? { Html: { Data: html, Charset: 'UTF-8' } } : {}),
        },
        ...(extraHeaders.length ? { Headers: extraHeaders } : {}),
      } },
    }), { abortSignal: AbortSignal.timeout(5000) });
    return response.MessageId;
  } catch (error) {
    // Error name only: the full error can echo the recipient's address.
    // Returning instead of throwing is the fallback: the caller marks the
    // log row failed and the visitor still sees "sent".
    console.error(`Inquiry ${label} failed:`, error.name);
    return undefined;
  }
}

async function recordResult(emailId, messageId) {
  if (messageId) {
    await pool.query(
      "UPDATE public.email_log SET status = 'sent', sent_at = now(), ses_message_id = $2 WHERE email_id = $1",
      [emailId, messageId]
    );
  } else {
    await pool.query("UPDATE public.email_log SET status = 'failed' WHERE email_id = $1", [emailId]);
  }
}

// Auto-reply to the submitter, then the staff alert. Each is logged on its
// own, so a failed alert never hides a sent receipt (or the reverse).
export async function sendInquiryEmails({ inquiryId, emailId, email, alert }) {
  const receiptId = await sendEmail({
    to: email, replyTo: INQUIRY_REPLY_TO_EMAIL, subject: receiptSubject, body: receiptBody, label: 'receipt',
  });
  await recordResult(emailId, receiptId);
  if (receiptId) {
    await pool.query(
      'UPDATE public.inquiry SET auto_reply_sent_at = now() WHERE inquiry_id = $1 AND auto_reply_sent_at IS NULL',
      [inquiryId]
    );
  }

  if (alert) {
    // Reply-To is the submitter, so staff can answer straight from their inbox.
    const alertId = await sendEmail({
      to: INQUIRY_STAFF_EMAIL, replyTo: email, subject: alert.subject, body: alert.body, label: 'staff alert',
    });
    await recordResult(alert.emailId, alertId);
  }
}
