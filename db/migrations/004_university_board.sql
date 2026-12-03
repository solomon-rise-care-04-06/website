-- Migration 004: the university project board, staff side (/admin/projects,
-- the application panel on /admin/inquiries/:id, lib/university.js).
-- Owner: Michael.
--
-- Why: staff need to score university applications against one rubric,
-- approve or reject them, and release funding one milestone at a time after
-- each progress report is approved. Until now the status columns took any
-- text and an application wasn't linked to the inquiry it came in with.
--
-- For a database made BEFORE this change. A new database gets the same from
-- db/srca-website-schema.sql, so `npm run db:init` never runs this file.
--
-- Run ONCE on RDS as postgres from srca-rds-shell, BEFORE deploying the code
-- (docs/runbook.md). One transaction: if anything fails, nothing changes.
-- Running it a second time is harmless (IF NOT EXISTS / DROP IF EXISTS).
BEGIN;

-- 1. Old status words to the new ones, before the CHECKs go on. Only these
--    two were ever used (db/seed.sql). Any other value makes the CHECK below
--    fail, which rolls the whole migration back: fix that row by hand, then
--    run this again.
UPDATE university_project SET status = 'funded'   WHERE status = 'in_progress';
UPDATE milestone          SET status = 'released' WHERE status = 'paid';

ALTER TABLE university_project DROP CONSTRAINT IF EXISTS university_project_status_check;
ALTER TABLE university_project ADD CONSTRAINT university_project_status_check
  CHECK (status IN ('open', 'closed', 'funded'));
ALTER TABLE university_application DROP CONSTRAINT IF EXISTS university_application_status_check;
ALTER TABLE university_application ADD CONSTRAINT university_application_status_check
  CHECK (status IN ('submitted', 'approved', 'rejected', 'withdrawn'));
ALTER TABLE milestone DROP CONSTRAINT IF EXISTS milestone_status_check;
ALTER TABLE milestone ADD CONSTRAINT milestone_status_check
  CHECK (status IN ('open', 'reported', 'approved', 'released'));

-- 2. Link each application to the contact-form inquiry it came in with, so
--    staff review it on that inquiry's page. Nullable (older applications
--    have none) and unique (one application per inquiry). Deleting an
--    inquiry keeps the application.
ALTER TABLE university_application ADD COLUMN IF NOT EXISTS inquiry_id INT REFERENCES inquiry(inquiry_id) ON DELETE SET NULL;
ALTER TABLE university_application DROP CONSTRAINT IF EXISTS university_application_inquiry_unique;
ALTER TABLE university_application ADD CONSTRAINT university_application_inquiry_unique UNIQUE (inquiry_id);

-- Who approved or rejected it, when, and why (a reason is required to reject).
ALTER TABLE university_application ADD COLUMN IF NOT EXISTS decided_by INT REFERENCES app_user(user_id);
ALTER TABLE university_application ADD COLUMN IF NOT EXISTS decided_at TIMESTAMPTZ;
ALTER TABLE university_application ADD COLUMN IF NOT EXISTS decision_note VARCHAR(500);

-- When a progress report was approved (report_approved_by already exists).
ALTER TABLE milestone ADD COLUMN IF NOT EXISTS report_approved_at TIMESTAMPTZ;

-- 3. Two more rubric criteria, for SRCA's own priorities.
INSERT INTO rubric_criterion (name, description, max_points) VALUES
  ('Fit with SRCA''s pillars', 'Does it serve one of SRCA''s pillars and the people in it?', 5),
  ('Sustainability after handoff', 'Can SRCA staff keep it running after the students leave?', 5)
ON CONFLICT (name) DO NOTHING;

-- 4. The app's own role (srca_app) reads and changes the board. Skipped where
--    the role doesn't exist.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'srca_app') THEN
    GRANT SELECT ON TABLE rubric_criterion TO srca_app;
    GRANT SELECT, INSERT, UPDATE ON TABLE university_project, university_application, application_score, milestone TO srca_app;
    GRANT USAGE, SELECT ON SEQUENCE university_project_uproject_id_seq, university_application_application_id_seq,
      application_score_score_id_seq, milestone_milestone_id_seq TO srca_app;
  END IF;
END $$;

COMMIT;
