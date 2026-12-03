-- Migration 003: AI triage and reply drafts for contact inquiries
-- (/admin/inquiries, lib/crm-ai.js). Owner: Michael.
--
-- For a database made BEFORE this change. A new database gets the same from
-- db/srca-website-schema.sql, so `npm run db:init` never runs this file.
--
-- Run ONCE on RDS as postgres from srca-rds-shell, BEFORE deploying the code
-- (docs/runbook.md). One transaction: if anything fails, nothing changes.
-- Running it a second time is harmless (IF NOT EXISTS throughout).
BEGIN;

-- ai_triage: all suggested pillars (suggested_pillar_id keeps the first),
-- whether the call worked, the ai_call_log row it came from, a one-line
-- reason, and staff decisions per field ({"type": {"decision": "accepted"}}).
ALTER TABLE ai_triage ADD COLUMN IF NOT EXISTS suggested_pillar_ids SMALLINT[] NOT NULL DEFAULT '{}';
ALTER TABLE ai_triage ADD COLUMN IF NOT EXISTS status VARCHAR(8) NOT NULL DEFAULT 'ok';
ALTER TABLE ai_triage ADD COLUMN IF NOT EXISTS call_id BIGINT REFERENCES ai_call_log(call_id) ON DELETE SET NULL;
ALTER TABLE ai_triage ADD COLUMN IF NOT EXISTS reason VARCHAR(300);
ALTER TABLE ai_triage ADD COLUMN IF NOT EXISTS decisions JSONB NOT NULL DEFAULT '{}';
ALTER TABLE ai_triage DROP CONSTRAINT IF EXISTS ai_triage_status_check;
ALTER TABLE ai_triage ADD CONSTRAINT ai_triage_status_check CHECK (status IN ('ok', 'failed'));

-- ai_override: what the AI said, next to what staff chose.
ALTER TABLE ai_override ADD COLUMN IF NOT EXISTS ai_value VARCHAR(50);

-- Which pillars each staff member looks after (given to the AI for the
-- owner suggestion; set by admins on /admin/inquiries).
CREATE TABLE IF NOT EXISTS staff_pillar_focus (
    user_id                INT NOT NULL REFERENCES app_user(user_id) ON DELETE CASCADE,
    pillar_id              SMALLINT NOT NULL REFERENCES pillar(pillar_id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, pillar_id)
);

-- The app's own role (docs/runbook.md, "Prepare the staff session table")
-- needs to read and replace pillar focus. Skipped where the role doesn't exist.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'srca_app') THEN
    GRANT SELECT, INSERT, DELETE ON TABLE staff_pillar_focus TO srca_app;
  END IF;
END $$;

COMMIT;
