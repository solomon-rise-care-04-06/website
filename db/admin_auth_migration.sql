-- Admin/field authentication additions. app_user already owns password_hash,
-- mfa_secret_enc, and mfa_enabled in the normalized schema. Keep password
-- hashes as text because the scrypt encoding is longer than a bcrypt hash.

ALTER TABLE app_user
  ALTER COLUMN password_hash TYPE TEXT,
  ADD COLUMN IF NOT EXISTS mfa_last_used_step BIGINT;

-- Shared persistent throttling so multiple Beanstalk instances use one limit.
CREATE TABLE IF NOT EXISTS admin_auth_rate_limit (
  bucket_key  TEXT PRIMARY KEY,
  hit_count   INTEGER NOT NULL DEFAULT 0,
  reset_at    TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS admin_auth_rate_limit_expiry_idx
  ON admin_auth_rate_limit (reset_at);
