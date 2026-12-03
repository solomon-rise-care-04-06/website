-- Approval and the project or business created from a contact inquiry.
-- Rerunnable. Existing inquiries start without approval.
BEGIN;

CREATE TABLE IF NOT EXISTS inquiry_work (
    inquiry_id             INT PRIMARY KEY REFERENCES inquiry(inquiry_id) ON DELETE CASCADE,
    approved_by            INT NOT NULL REFERENCES app_user(user_id),
    approved_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    project_id             INT UNIQUE REFERENCES project(project_id),
    business_id            INT UNIQUE REFERENCES business(business_id),
    converted_by           INT REFERENCES app_user(user_id),
    converted_at           TIMESTAMPTZ,
    CONSTRAINT inquiry_work_conversion_check CHECK (
      (num_nonnulls(project_id, business_id, converted_by, converted_at) = 0)
      OR (num_nonnulls(project_id, business_id) = 1 AND converted_by IS NOT NULL AND converted_at IS NOT NULL)
    )
);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'srca_app') THEN
    GRANT SELECT, INSERT, UPDATE ON TABLE inquiry_work TO srca_app;
    GRANT SELECT, INSERT ON TABLE project, business TO srca_app;
    GRANT USAGE, SELECT ON SEQUENCE project_project_id_seq, business_business_id_seq TO srca_app;
  END IF;
END $$;

COMMIT;
