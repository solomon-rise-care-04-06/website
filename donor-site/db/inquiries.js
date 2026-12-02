import { randomUUID } from 'node:crypto';
import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import { createPool } from './connection.js';

const { DATABASE_URL, INQUIRY_DATABASE_URL, INQUIRY_FROM_EMAIL, INQUIRY_REPLY_TO_EMAIL, AWS_REGION, NODE_ENV } = process.env;
const connectionString = INQUIRY_DATABASE_URL || (NODE_ENV !== 'production' ? DATABASE_URL : undefined);
const hostname = connectionString && new URL(connectionString).hostname;
const isLocalDatabase = ['localhost', '127.0.0.1', '[::1]'].includes(hostname);
const inquiryConnection = (INQUIRY_DATABASE_URL || isLocalDatabase) && { connectionString };
const pool = createPool(inquiryConnection, 'inquiry', { max: 4 });
export const inquiriesAvailable = Boolean(pool);

// Local previews record a receipt in the local database without contacting SES.
const previewEmail = NODE_ENV !== 'production' && isLocalDatabase;
const ses = !previewEmail && INQUIRY_FROM_EMAIL && AWS_REGION
  ? new SESv2Client({ region: AWS_REGION, maxAttempts: 1 })
  : null;
const receiptSubject = 'We received your inquiry';
const receiptBody = 'Thank you for contacting Solomon Rise and Care. We received your inquiry, and our team will review it.';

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
         consent_to_contact, consent_at, newsletter_opt_in)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, true, now(), $9)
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

    await client.query('COMMIT');
    return { inquiryId, emailId: receipt.email_id, email: values.email };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function sendInquiryReceipt({ inquiryId, emailId, email }) {
  let messageId;
  try {
    if (previewEmail) {
      messageId = `preview-${randomUUID()}`;
    } else if (ses) {
      const response = await ses.send(new SendEmailCommand({
        FromEmailAddress: INQUIRY_FROM_EMAIL,
        Destination: { ToAddresses: [email] },
        ReplyToAddresses: INQUIRY_REPLY_TO_EMAIL ? [INQUIRY_REPLY_TO_EMAIL] : undefined,
        Content: { Simple: {
          Subject: { Data: receiptSubject, Charset: 'UTF-8' },
          Body: { Text: { Data: receiptBody, Charset: 'UTF-8' } },
        } },
      }), { abortSignal: AbortSignal.timeout(5000) });
      messageId = response.MessageId;
    } else {
      console.error('Inquiry receipts need INQUIRY_FROM_EMAIL and AWS_REGION.');
    }
  } catch (error) {
    console.error('Inquiry receipt failed:', error.name);
  }
  if (messageId) {
    await pool.query(`
      WITH sent AS (
        UPDATE public.email_log SET status = 'sent', sent_at = now(), ses_message_id = $2
        WHERE email_id = $1 RETURNING sent_at
      )
      UPDATE public.inquiry SET auto_reply_sent_at = sent.sent_at FROM sent WHERE inquiry_id = $3
    `, [emailId, messageId, inquiryId]);
  } else {
    await pool.query("UPDATE public.email_log SET status = 'failed' WHERE email_id = $1", [emailId]);
  }
}
