-- 007: the three OKR views behind /admin/okrs and the Goals strip on the
-- staff Overview (lib/okr.js). Owner: Michael. Spec: "OKR and Database Spec
-- (draft)".
--
-- Why views: the definitions live in ONE place, next to the data, and the
-- app reads one row from each. Every view returns the same four columns:
--   numerator    people (or places) that meet the bar
--   denominator  people (or places) the KR is about
--   pct          100 * numerator / denominator, one decimal; NULL when the
--                denominator is 0 (NULLIF), so an empty base reads as "not
--                enough data yet" instead of a divide-by-zero error or a
--                misleading 0%
--   as_of        when the numbers were computed (now())
--
-- WINDOWS: '7 days' and '30 days' below MUST match OKR_TARGETS in
-- lib/okr.js (activationWindowDays, retentionWindowDays). Ash (PO) owns those
-- numbers. test/okr.test.js fails if the two drift apart, so change both
-- together (SRCA may move the 30-day window to 45 days if sites are visited
-- monthly). The same views are in db/srca-website-schema.sql for fresh databases.
--
-- "Approved" everywhere means field_entry.review_status = 'approved': an
-- entry only counts once a staff member has checked it, the same bar the
-- public site uses. Times are field_entry.recorded_at (when the agent saved
-- it on the phone), because that is when the work happened, not when the
-- phone found signal to sync.
--
-- Numbered after 006_newsletter_email.sql (Frankie's). The two are
-- independent: 006 changes contact and email_log; this file only reads
-- tables that exist since the first schema, so it is safe on any database
-- with those. CREATE OR REPLACE makes a second run harmless.
BEGIN;

-- Activation KR (target 80%): of active field staff whose account is at least
-- 7 days old, the share whose FIRST approved entry was recorded within 7 days
-- of their account being created. Staff created in the last 7 days are left
-- out: they haven't had their full 7 days yet, so counting them would pull
-- the number down for no reason.
CREATE OR REPLACE VIEW v_okr_activation AS
WITH base AS (
    SELECT u.user_id, u.created_at,
           (SELECT min(e.recorded_at) FROM field_entry e
             WHERE e.recorded_by = u.user_id AND e.review_status = 'approved') AS first_approved_at
    FROM app_user u
    WHERE u.role = 'field' AND u.is_active
      AND u.created_at <= now() - interval '7 days'
)
SELECT count(*) FILTER (WHERE first_approved_at < created_at + interval '7 days')::int AS numerator,
       count(*)::int AS denominator,
       round(100.0 * count(*) FILTER (WHERE first_approved_at < created_at + interval '7 days')
             / NULLIF(count(*), 0), 1) AS pct,
       now() AS as_of
FROM base;

-- Retention KR (target 75%): of active field staff whose first approved
-- entry is at least 30 days old (so they have had a full window to come
-- back), the share with an approved entry recorded in the last 30 days.
-- Staff with no approved entry at all are activation's problem, not
-- retention's, so they are not in this base.
CREATE OR REPLACE VIEW v_okr_retention AS
WITH per_agent AS (
    SELECT u.user_id, min(e.recorded_at) AS first_approved_at, max(e.recorded_at) AS last_approved_at
    FROM app_user u
    JOIN field_entry e ON e.recorded_by = u.user_id AND e.review_status = 'approved'
    WHERE u.role = 'field' AND u.is_active
    GROUP BY u.user_id
),
base AS (
    SELECT * FROM per_agent WHERE first_approved_at <= now() - interval '30 days'
)
SELECT count(*) FILTER (WHERE last_approved_at >= now() - interval '30 days')::int AS numerator,
       count(*)::int AS denominator,
       round(100.0 * count(*) FILTER (WHERE last_approved_at >= now() - interval '30 days')
             / NULLIF(count(*), 0), 1) AS pct,
       now() AS as_of
FROM base;

-- Results freshness (no target yet): of active projects and operating
-- businesses, the share with an approved entry recorded in the last 30
-- days. A place nobody has reported on for a month is a place whose numbers
-- on the public site are going stale. Public or not, every place counts:
-- staff need to know about all of them.
CREATE OR REPLACE VIEW v_okr_freshness AS
WITH places AS (
    SELECT EXISTS (SELECT 1 FROM field_entry e
                    WHERE e.project_id = p.project_id AND e.review_status = 'approved'
                      AND e.recorded_at >= now() - interval '30 days') AS fresh
    FROM project p WHERE p.status = 'active'
    UNION ALL
    SELECT EXISTS (SELECT 1 FROM field_entry e
                    WHERE e.business_id = b.business_id AND e.review_status = 'approved'
                      AND e.recorded_at >= now() - interval '30 days')
    FROM business b WHERE b.status = 'operating'
)
SELECT count(*) FILTER (WHERE fresh)::int AS numerator,
       count(*)::int AS denominator,
       round(100.0 * count(*) FILTER (WHERE fresh) / NULLIF(count(*), 0), 1) AS pct,
       now() AS as_of
FROM places;

-- The app's own role on RDS reads the views (a view runs with its owner's
-- rights, so srca_app needs nothing on the tables underneath). Skipped where
-- the role doesn't exist, e.g. a laptop. Same pattern as 004 and 005.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'srca_app') THEN
    GRANT SELECT ON TABLE v_okr_activation TO srca_app;
    GRANT SELECT ON TABLE v_okr_retention TO srca_app;
    GRANT SELECT ON TABLE v_okr_freshness TO srca_app;
  END IF;
END $$;

COMMIT;
