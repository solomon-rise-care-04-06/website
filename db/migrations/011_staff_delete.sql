-- 011: deleting unused staff accounts from the Staff page (lib/staff-delete.js).
-- Owner: Michael, Dec 2026. Safe to run more than once. One transaction.
--
-- 1. audit_log.user_id no longer has a foreign key to app_user. The audit log
--    is append-only (the app role has SELECT and INSERT on it, nothing else;
--    see migration notes for #51), so an account's past rows can't be changed
--    when it is deleted, and with the key in place Postgres would refuse to
--    delete anyone who ever signed in. Old rows keep the account's number as
--    written; the 'account_delete' row records which email, name and role
--    that number was, and /admin/audit shows that email.
-- 2. The app role may delete staff accounts and their phone sign-ins.
--    Everything else that points at app_user (entries, reviews, approvals)
--    still has its foreign key, so accounts with real work can't be deleted.
BEGIN;

ALTER TABLE audit_log DROP CONSTRAINT IF EXISTS audit_log_user_id_fkey;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'srca_app') THEN
    GRANT DELETE ON TABLE app_user, field_session TO srca_app;
  END IF;
END $$;

COMMIT;
