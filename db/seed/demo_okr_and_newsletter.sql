-- Demo data for the Goals page (/admin/okrs) and a placeholder newsletter about
-- SRCA's three businesses. Owner: Michael. DEMO DATA, NOT REAL RESULTS.
--
-- Run AFTER db/seed.sql (it needs businesses 1-3, project
-- 'gizo-shelter-repair' and an active editor), and after migrations 004-007.
-- On RDS: as postgres, see docs/runbook.md. Then run
-- scripts/create-demo-newsletter.js, which makes the newsletter draft
-- through the normal pipeline (lib/newsletter.js createDraft). This file
-- never writes a newsletter row or any body_html itself.
--
-- Safe to run more than once: every row has a fixed key (UUIDs for entries,
-- emails for staff) and ON CONFLICT DO NOTHING, and the one UPDATE sets a
-- value rather than changing it. Separate from db/seed.sql on purpose, so the
-- data the existing tests rely on doesn't change.
--
-- What it adds:
--   (a) 12 demo field staff (field01..field12@demo.srca.invalid, no
--       password, active), created 10-88 days before the run, with approved
--       visits arranged so the two KRs land between 55% and 90%:
--         - field05 and field10 never had an entry approved;
--         - field02 and field06 last had an entry approved 40+ days ago;
--         - field03 joined 72 days ago but waited 12 days for a first
--           approved entry (so isn't "activated").
--       With db/seed.sql's three field agents (who count too), expect about
--       activation 9 of 15 (60%) and retention 7 of 11 (63.6%) on the day it
--       runs. The numbers drift as days pass, because the KRs are "last 30
--       days" measures and the staff dates are relative to the run.
--       Their visits are at Gizo Shelter Repair (a planning-stage, non-public
--       project), so they don't add people-served figures to the
--       placeholder newsletter, which is about the businesses.
--   (b) approved October 2026 business numbers for all three businesses,
--       entered and approved between 16 and 29 November 2026 (the
--       placeholder newsletter's period), in the same business_metric shape
--       as db/seed.sql.
--   (c) Gizo Coconut Oil made public, so the newsletter covers all three.
--
-- No story is added: none of db/seed.sql's consent rows belongs to anyone at
-- one of the businesses (they are for the Tanagai school and Gizo shelter
-- visits, and one is withdrawn), so a business story would have no honest
-- consent behind it. No photos either (an issue can publish without one).

-- Fail loudly instead of quietly inserting nothing.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app_user WHERE role = 'editor' AND is_active) THEN
    RAISE EXCEPTION 'demo seed: needs an active editor to approve the demo entries (run db/seed.sql first)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM project WHERE slug = 'gizo-shelter-repair') THEN
    RAISE EXCEPTION 'demo seed: needs project gizo-shelter-repair (run db/seed.sql first)';
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- (a) Demo field staff. created_at is relative to the run (now()), so the
-- KRs show sensible numbers on the day the demo is set up.
-- ---------------------------------------------------------------------------
INSERT INTO app_user (email, full_name, role, password_hash, is_active, created_at, updated_at)
SELECT v.email, v.full_name, 'field', NULL, true, now() - make_interval(days => v.days_ago), now() - make_interval(days => v.days_ago)
FROM (VALUES
  ('field01@demo.srca.invalid', 'Demo Field Agent 01', 88),
  ('field02@demo.srca.invalid', 'Demo Field Agent 02', 80),
  ('field03@demo.srca.invalid', 'Demo Field Agent 03', 72),
  ('field04@demo.srca.invalid', 'Demo Field Agent 04', 66),
  ('field05@demo.srca.invalid', 'Demo Field Agent 05', 58),
  ('field06@demo.srca.invalid', 'Demo Field Agent 06', 52),
  ('field07@demo.srca.invalid', 'Demo Field Agent 07', 46),
  ('field08@demo.srca.invalid', 'Demo Field Agent 08', 40),
  ('field09@demo.srca.invalid', 'Demo Field Agent 09', 36),
  ('field10@demo.srca.invalid', 'Demo Field Agent 10', 24),
  ('field11@demo.srca.invalid', 'Demo Field Agent 11', 33),
  ('field12@demo.srca.invalid', 'Demo Field Agent 12', 10)
) AS v(email, full_name, days_ago)
ON CONFLICT (email) DO NOTHING;

-- Their visits. days_ago = when the visit was recorded on the phone. A
-- visit's reviewer is the first active editor, the day after (never in the
-- future). 'approved' entries count for the KRs; the pending and rejected
-- ones are there so "never approved" means something real.
--   agent  approved visits (days ago)   other
--   01     86, 3                        first within 2 days of joining
--   02     79, 45                       lapsed: last approved 45 days ago
--   03     60, 5                        first approved 12 days after joining
--   04     63, 4
--   05     -                            rejected at 50, pending at 20
--   06     50, 40                       lapsed: last approved 40 days ago
--   07     45, 2
--   08     38, 6
--   09     34, 7
--   10     -                            pending at 3
--   11     31, 1
--   12     8                            joined 10 days ago
INSERT INTO field_entry (entry_id, project_id, entry_type, entry_date, people_served, latitude, longitude,
                         location_source, gps_accuracy_m, note, recorded_by, recorded_at, synced_at,
                         review_status, reviewed_by, reviewed_at, review_note, updated_by, version)
SELECT v.entry_id::uuid, p.project_id, 'visit',
       ((now() - make_interval(days => v.days_ago)) AT TIME ZONE 'Pacific/Guadalcanal')::date,
       NULL, p.latitude, p.longitude, 'project_default', NULL,
       'Demo visit: roof measurements for the repair plan.',
       u.user_id, now() - make_interval(days => v.days_ago), now() - make_interval(days => v.days_ago) + interval '4 hours',
       v.status,
       CASE WHEN v.status = 'pending' THEN NULL ELSE ed.user_id END,
       CASE WHEN v.status = 'pending' THEN NULL ELSE LEAST(now() - make_interval(days => v.days_ago) + interval '1 day', now()) END,
       CASE WHEN v.status = 'rejected' THEN 'Demo: no GPS and no note, please redo.' END,
       u.user_id, 1
FROM (VALUES
  ('de300000-0000-4000-8000-000000000101', 'field01@demo.srca.invalid', 86, 'approved'),
  ('de300000-0000-4000-8000-000000000102', 'field01@demo.srca.invalid',  3, 'approved'),
  ('de300000-0000-4000-8000-000000000201', 'field02@demo.srca.invalid', 79, 'approved'),
  ('de300000-0000-4000-8000-000000000202', 'field02@demo.srca.invalid', 45, 'approved'),
  ('de300000-0000-4000-8000-000000000301', 'field03@demo.srca.invalid', 60, 'approved'),
  ('de300000-0000-4000-8000-000000000302', 'field03@demo.srca.invalid',  5, 'approved'),
  ('de300000-0000-4000-8000-000000000401', 'field04@demo.srca.invalid', 63, 'approved'),
  ('de300000-0000-4000-8000-000000000402', 'field04@demo.srca.invalid',  4, 'approved'),
  ('de300000-0000-4000-8000-000000000501', 'field05@demo.srca.invalid', 50, 'rejected'),
  ('de300000-0000-4000-8000-000000000502', 'field05@demo.srca.invalid', 20, 'pending'),
  ('de300000-0000-4000-8000-000000000601', 'field06@demo.srca.invalid', 50, 'approved'),
  ('de300000-0000-4000-8000-000000000602', 'field06@demo.srca.invalid', 40, 'approved'),
  ('de300000-0000-4000-8000-000000000701', 'field07@demo.srca.invalid', 45, 'approved'),
  ('de300000-0000-4000-8000-000000000702', 'field07@demo.srca.invalid',  2, 'approved'),
  ('de300000-0000-4000-8000-000000000801', 'field08@demo.srca.invalid', 38, 'approved'),
  ('de300000-0000-4000-8000-000000000802', 'field08@demo.srca.invalid',  6, 'approved'),
  ('de300000-0000-4000-8000-000000000901', 'field09@demo.srca.invalid', 34, 'approved'),
  ('de300000-0000-4000-8000-000000000902', 'field09@demo.srca.invalid',  7, 'approved'),
  ('de300000-0000-4000-8000-000000001001', 'field10@demo.srca.invalid',  3, 'pending'),
  ('de300000-0000-4000-8000-000000001101', 'field11@demo.srca.invalid', 31, 'approved'),
  ('de300000-0000-4000-8000-000000001102', 'field11@demo.srca.invalid',  1, 'approved'),
  ('de300000-0000-4000-8000-000000001201', 'field12@demo.srca.invalid',  8, 'approved')
) AS v(entry_id, email, days_ago, status)
JOIN app_user u ON u.email = v.email
JOIN project p ON p.slug = 'gizo-shelter-repair'
CROSS JOIN (SELECT user_id FROM app_user WHERE role = 'editor' AND is_active ORDER BY user_id LIMIT 1) AS ed
ON CONFLICT (entry_id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- (b) October 2026 numbers for the three businesses, in SBD, recorded and
-- approved inside 16-29 November 2026 (Honiara time, UTC+11). Believable
-- next to db/seed.sql's August figures: the bakery a little up on 18,400,
-- the co-op up on 7,600 with one more sewer, the coconut oil press (a
-- startup) still under its 6,000 target. Recorded by demo agents who were
-- already active, so these don't change who counts as activated.
-- ---------------------------------------------------------------------------
INSERT INTO field_entry (entry_id, business_id, entry_type, entry_date, latitude, longitude, location_source,
                         gps_accuracy_m, note, recorded_by, recorded_at, synced_at, review_status, reviewed_by,
                         reviewed_at, updated_by, version)
SELECT v.entry_id::uuid, b.business_id, 'business_metrics', v.entry_date::date, b.latitude, b.longitude, 'gps', 12,
       v.note, u.user_id, v.recorded_at::timestamptz, v.recorded_at::timestamptz + interval '3 hours', 'approved',
       ed.user_id, v.reviewed_at::timestamptz, u.user_id, 1
FROM (VALUES
  ('de300000-0000-4000-8000-00000000b001', 1, 'field01@demo.srca.invalid', '2026-11-18', '2026-11-18 16:20+11', '2026-11-19 09:10+11', 'Demo: October numbers from the ledger.'),
  ('de300000-0000-4000-8000-00000000b002', 2, 'field04@demo.srca.invalid', '2026-11-21', '2026-11-21 14:05+11', '2026-11-23 10:30+11', 'Demo: October sales and hours.'),
  ('de300000-0000-4000-8000-00000000b003', 3, 'field07@demo.srca.invalid', '2026-11-25', '2026-11-25 11:40+11', '2026-11-26 15:00+11', 'Demo: October oil sales at the Gizo market.')
) AS v(entry_id, business_id, email, entry_date, recorded_at, reviewed_at, note)
JOIN business b ON b.business_id = v.business_id
JOIN app_user u ON u.email = v.email
CROSS JOIN (SELECT user_id FROM app_user WHERE role = 'editor' AND is_active ORDER BY user_id LIMIT 1) AS ed
ON CONFLICT (entry_id) DO NOTHING;

-- Only for entries that exist (a database without one of the businesses
-- simply gets fewer rows instead of a foreign-key error).
INSERT INTO business_metric (entry_id, reporting_month, employee_count, hours_worked, revenue_sbd, cogs_sbd, wages_sbd, other_costs_sbd, roadblocks)
SELECT v.entry_id::uuid, '2026-10-01', v.employees, v.hours, v.revenue, v.cogs, v.wages, v.other, v.roadblocks
FROM (VALUES
  ('de300000-0000-4000-8000-00000000b001', 7, 1040, 19250, 7600, 6900, 1150, 'Demo: oven repair took two days.'),
  ('de300000-0000-4000-8000-00000000b002', 5,  640,  8350, 3350, 3300,  450, NULL),
  ('de300000-0000-4000-8000-00000000b003', 3,  410,  3900, 1500, 1650,  300, 'Demo: boat to Gizo market cancelled once.')
) AS v(entry_id, employees, hours, revenue, cogs, wages, other, roadblocks)
JOIN field_entry e ON e.entry_id = v.entry_id::uuid
ON CONFLICT (entry_id) DO NOTHING;

-- ---------------------------------------------------------------------------
-- (c) Demo: Gizo Coconut Oil shown publicly so the placeholder newsletter covers all three businesses. SRCA to confirm.
-- (The newsletter only uses entries at public places; see lib/newsletter.js
-- periodEntries. Setting it to true again on a second run changes nothing.)
-- ---------------------------------------------------------------------------
UPDATE business SET is_public = true WHERE business_id = 3;
