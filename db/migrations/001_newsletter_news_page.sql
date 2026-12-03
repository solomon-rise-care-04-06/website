-- Migration 001: newsletter issues on the public /news page.
--
-- Adds to an EXISTING database exactly what db/srca-website-schema.sql now has for
-- newsletters: seven columns, four constraints, and the v_public_newsletters
-- view. Fresh databases get these from db/srca-website-schema.sql, so `npm run db:init`
-- does NOT run this file.
--
-- Run it ONCE on RDS, as the database owner (postgres), from srca-rds-shell,
-- BEFORE deploying the code that uses it (docs/runbook.md, "Apply migration
-- 001"). It is one transaction: if anything fails, nothing changes. Running
-- it a second time fails at the first ADD COLUMN ("already exists") and
-- changes nothing, which is how you can tell it has been applied.
BEGIN;

ALTER TABLE newsletter
    ADD COLUMN slug              VARCHAR(120) UNIQUE,
    ADD COLUMN summary           VARCHAR(300),
    ADD COLUMN recipient_count   INT CHECK (recipient_count >= 0),
    ADD COLUMN web_published_at  TIMESTAMPTZ,
    ADD COLUMN web_hidden_at     TIMESTAMPTZ,
    ADD COLUMN web_hidden_by     INT REFERENCES app_user(user_id),
    ADD COLUMN web_hidden_reason VARCHAR(200),
    ADD CONSTRAINT newsletter_period_unique UNIQUE (period_start, period_end),
    ADD CONSTRAINT newsletter_web_needs_approval CHECK (web_published_at IS NULL
        OR (status IN ('approved', 'sent') AND slug IS NOT NULL AND approved_by IS NOT NULL)),
    ADD CONSTRAINT newsletter_hidden_needs_published CHECK (web_hidden_at IS NULL OR web_published_at IS NOT NULL),
    ADD CONSTRAINT newsletter_hidden_together CHECK ((web_hidden_at IS NULL) = (web_hidden_by IS NULL));

CREATE VIEW v_public_newsletters AS
SELECT newsletter_id, slug, subject, summary, period_start, period_end, web_published_at, body_html
FROM newsletter
WHERE status IN ('approved', 'sent')
  AND web_published_at IS NOT NULL
  AND web_hidden_at IS NULL;

COMMIT;
