-- 006: email the approved newsletter to subscribers (lib/newsletter.js
-- sendIssue, lib/subscribers.js, lib/newsletter-email.js). Owner: Frankie.
--
-- Why each change:
--   1. email_log_newsletter_once: one row per subscriber per issue, enforced
--      by the database. A double click on "Approve and publish", a retry, or
--      two servers sending at once can never email someone the same issue
--      twice.
--   2. contact.newsletter_source: how each person joined the list ('inquiry'
--      form checkbox, the /news 'signup' box, or added by 'staff'), so SRCA
--      can show where every subscriber's consent came from.
--   3. email_log status 'skipped': a recipient row whose person unsubscribed
--      after the issue was approved but before their email went out. Not
--      sent, and not a failure to retry.
--
-- One transaction. Safe to run more than once (IF NOT EXISTS, and the
-- status check is dropped and recreated with the same name).
BEGIN;

CREATE UNIQUE INDEX IF NOT EXISTS email_log_newsletter_once
  ON email_log (newsletter_id, contact_id) WHERE template = 'newsletter';

ALTER TABLE contact ADD COLUMN IF NOT EXISTS newsletter_source VARCHAR(16);
ALTER TABLE contact DROP CONSTRAINT IF EXISTS contact_newsletter_source_check;
ALTER TABLE contact ADD CONSTRAINT contact_newsletter_source_check
  CHECK (newsletter_source IN ('inquiry', 'signup', 'staff'));

ALTER TABLE email_log DROP CONSTRAINT IF EXISTS email_log_status_check;
ALTER TABLE email_log ADD CONSTRAINT email_log_status_check
  CHECK (status IN ('draft', 'approved', 'sent', 'failed', 'bounced', 'skipped'));

-- The app's role on RDS (only where it exists; local databases skip it).
-- Subscribers are contacts (insert on signup, update on unsubscribe); each
-- newsletter email is an email_log row. No DELETE: contacts are never
-- removed, only marked unsubscribed.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'srca_app') THEN
    GRANT SELECT, INSERT, UPDATE ON TABLE contact, email_log TO srca_app;
    GRANT USAGE, SELECT ON SEQUENCE contact_contact_id_seq, email_log_email_id_seq TO srca_app;
  END IF;
END $$;

COMMIT;
