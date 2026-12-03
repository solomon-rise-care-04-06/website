-- Minimal data for the automated tests. Runs after db/srca-website-schema.sql, which has
-- already inserted the reference data (pillars, provinces, alert rules), so
-- this file looks those up by name instead of hard-coding ids.
-- Never real people: example.org addresses and made-up names only.
-- (Frankie's db/seed.sql is the full demo data set; this is deliberately tiny
-- so each test can reason about exactly what's in the database.)

-- password_hash / mfa_secret_enc are filled in by Phase 1, once the
-- verifyPasswordAndTotp format is settled with Heidi.
INSERT INTO app_user (email, full_name, role) VALUES
  ('agent@example.org',  'Test Field Agent', 'field'),
  ('editor@example.org', 'Test Editor',      'editor');

-- Two projects in different pillars and provinces, so tests can check that
-- the pillar shown on the phone comes from the place, not from the entry.
INSERT INTO project (pillar_id, name, slug, province_id, latitude, longitude, status) VALUES
  ((SELECT pillar_id FROM pillar WHERE slug = 'education'),
   'Test School Literacy', 'test-school-literacy',
   (SELECT province_id FROM province WHERE name = 'Honiara'), -9.433000, 159.950000, 'active'),
  ((SELECT pillar_id FROM pillar WHERE slug = 'job-creation'),
   'Test Market Vendors', 'test-market-vendors',
   (SELECT province_id FROM province WHERE name = 'Malaita'), -8.770000, 160.700000, 'active');

-- Two businesses; business_metrics entries point at these (and the
-- same_business_month conflict test needs two entries on one of them).
-- Every business belongs to the project that started it (business.project_id).
-- Both sit under the jobs project, so a test can send an entry with
-- project = school + business = bakery and check the server corrects it.
INSERT INTO business (project_id, pillar_id, name, slug, province_id, latitude, longitude, status) VALUES
  ((SELECT project_id FROM project WHERE slug = 'test-market-vendors'),
   (SELECT pillar_id FROM pillar WHERE slug = 'job-creation'),
   'Test Bakery', 'test-bakery',
   (SELECT province_id FROM province WHERE name = 'Honiara'), -9.431000, 159.955000, 'active'),
  ((SELECT project_id FROM project WHERE slug = 'test-market-vendors'),
   (SELECT pillar_id FROM pillar WHERE slug = 'job-creation'),
   'Test Sewing Group', 'test-sewing-group',
   (SELECT province_id FROM province WHERE name = 'Malaita'), -8.772000, 160.702000, 'active');

-- One playbook card in both languages. card_code is NOT NULL UNIQUE in the
-- final schema; staff and the Coach refer to cards by it.
INSERT INTO playbook_card (card_code, topic, sort_order) VALUES ('T-PRICE', 'pricing', 1);
INSERT INTO playbook_card_text (card_id, lang, title, problem_signs, what_to_say, exercise)
SELECT card_id, lang, title, 'Selling below cost.', 'Add up what one loaf costs to make.', 'Price three items together.'
  FROM playbook_card, (VALUES ('en', 'Test pricing card'), ('pis', 'Test praes kad')) AS t(lang, title)
 WHERE card_code = 'T-PRICE';
