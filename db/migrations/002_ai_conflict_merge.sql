-- Migration 002: allow ai_call_log.feature = 'conflict_merge' (the AI merge
-- suggestion on /admin/conflicts, lib/conflicts.js).
--
-- For a database made BEFORE this change. A new database gets the same CHECK
-- from db/srca-website-schema.sql, so `npm run db:init` never runs this file.
--
-- Run ONCE on RDS as postgres from srca-rds-shell, BEFORE deploying the code
-- (docs/runbook.md). It runs in one transaction: if anything fails, nothing
-- changes. Running it a second time is harmless (it re-creates the same CHECK).
--
-- ai_call_log_feature_check is the name Postgres gave the inline CHECK in
-- db/srca-website-schema.sql (table_column_check).
BEGIN;

ALTER TABLE ai_call_log DROP CONSTRAINT ai_call_log_feature_check;
ALTER TABLE ai_call_log ADD CONSTRAINT ai_call_log_feature_check CHECK (feature IN (
  'triage', 'draft_reply', 'entry_summary', 'supporter_email', 'weekly_digest',
  'newsletter_draft', 'coach_answer', 'conflict_merge'));

COMMIT;
