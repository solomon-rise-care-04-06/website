-- SRCA database schema (IS 402).
-- Owner: Frankie. All schema changes go through Frankie so the ERD, the 3NF
-- Excel workbook and this script stay in sync.
-- Run: npm run db:init  (needs DATABASE_URL)

-- Placeholder so the script runs; replace with the normalized tables from the ERD.
CREATE TABLE IF NOT EXISTS app_user (
  user_id    SERIAL PRIMARY KEY,
  email      VARCHAR(255) NOT NULL UNIQUE,
  role       VARCHAR(10)  NOT NULL CHECK (role IN ('admin', 'editor', 'viewer', 'field')),
  created_at TIMESTAMPTZ  NOT NULL DEFAULT now(),
  is_active  BOOLEAN      NOT NULL DEFAULT true
);
