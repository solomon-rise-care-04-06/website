-- db/seed.sql: sample rows from INTEX_Database_Normalization_4-06.xlsx ("3rd Normal Form w IDs" tab).
-- Run after srca-website-schema.sql. Reference lists (pillar, province, support_type, rubric_criterion, alert_rule) come from it.
BEGIN;

INSERT INTO organization (org_id, name, org_type, website, country_code, is_public_partner, created_at, updated_at) VALUES
  (1, 'Pacific Hope Foundation', 'foundation', 'pacifichope.org', 'US', false, '2026-09-05 16:20', '2026-09-05 16:20'),
  (2, 'Wasatch University', 'university', 'wasatch.edu', 'US', false, '2026-09-06 13:02', '2026-09-06 13:02'),
  (3, 'Reed Logistics', 'business', 'reedlogistics.com', 'US', false, '2026-09-10 11:45', '2026-09-10 11:45');

INSERT INTO ai_call_log (call_id, feature, model_id, input_tokens, output_tokens, cost_usd, status, error_message, created_at) VALUES
  (1, 'triage', 'claude-haiku-4-5', 850, 210, 0.0019, 'ok', NULL, '2026-09-02 19:42'),
  (2, 'draft_reply', 'claude-haiku-4-5', 1200, 380, 0.0031, 'ok', NULL, '2026-09-05 16:21'),
  (3, 'coach_answer', 'claude-haiku-4-5', 900, 300, 0.0024, 'ok', NULL, '2026-09-11 19:22'),
  (4, 'triage', 'claude-haiku-4-5', 0, 0, 0, 'error', '503 Service Unavailable', '2026-09-11 03:13'),
  (5, 'newsletter_draft', 'claude-sonnet-4-5', 6400, 1500, 0.0417, 'ok', NULL, '2026-09-15 09:00');

-- content_block rows come from the schema (migration 010).
-- The founders are named on the About page; the rest are clearly marked
-- examples. All hidden until staff choose to show them (/admin/site/team).
INSERT INTO team_member (team_member_id, full_name, title, bio, photo_s3_key, is_board, is_named_contact, contact_for_type, public_email, sort_order, is_visible) VALUES
  (1, 'Corey Lindley', 'Co-founder', 'Co-founded Solomon Rise and Care Association in 2025 after serving an 18-month mission in the Solomon Islands.', NULL, false, false, NULL, NULL, 1, false),
  (2, 'Janis Lindley', 'Co-founder', 'Co-founded Solomon Rise and Care Association in 2025 after serving an 18-month mission in the Solomon Islands.', NULL, false, false, NULL, NULL, 2, false),
  (3, 'Example board member', 'Example title', 'Example entry. Replace it with a real person, or delete it.', NULL, true, false, NULL, NULL, 3, false),
  (4, 'Example staff member', 'Example title', 'Example entry. Replace it with a real person, or delete it.', NULL, false, false, NULL, NULL, 4, false);

INSERT INTO exchange_rate (rate_date, usd_per_sbd, source, fetched_at) VALUES
  ('2026-09-14', 0.1185, 'open.er-api.com', '2026-09-14 06:00'),
  ('2026-09-15', 0.1182, 'open.er-api.com', '2026-09-15 06:00'),
  ('2026-09-16', 0.11865, 'open.er-api.com', '2026-09-16 06:00');

INSERT INTO page_view_daily (view_date, path, views) VALUES
  ('2026-09-14', '/', 212),
  ('2026-09-14', '/get-involved', 47),
  ('2026-09-14', '/impact-map', 31),
  ('2026-09-15', '/', 198);

INSERT INTO app_user (user_id, email, full_name, role, password_hash, mfa_secret_enc, mfa_enabled, province_id, is_active, last_login_at, created_at, updated_at) VALUES
  (1, 'example.admin@example.org', 'Example Admin', 'admin', '$argon2id$v=19$k3Jd9a', 'enc:JBSWY3DP01', true, NULL, true, '2026-09-15 08:02', '2025-06-01 10:00', '2025-06-01 10:00'),
  (2, 'example.editor@example.org', 'Example Editor', 'editor', '$argon2id$v=19$p7Qw2m', 'enc:JBSWY3DP02', true, NULL, true, '2026-09-19 09:55', '2025-06-01 10:05', '2025-06-01 10:05'),
  (3, 'example.viewer@example.org', 'Example Viewer', 'viewer', '$argon2id$v=19$x1Lr8c', 'enc:JBSWY3DP03', true, NULL, true, '2026-09-10 20:14', '2025-09-15 12:00', '2025-09-15 12:00'),
  (4, 'john.maeke@srca.org', 'John Maeke', 'field', '$argon2id$v=19$b4Nt6v', 'enc:JBSWY3DP04', true, 1, true, '2026-08-20 07:00', '2025-08-01 09:00', '2025-08-01 09:00'),
  (5, 'grace.tuhaika@srca.org', 'Grace Tuhaika', 'field', '$argon2id$v=19$h8Ks3z', 'enc:JBSWY3DP05', true, 2, true, '2026-08-25 08:10', '2025-10-01 09:00', '2025-10-01 09:00'),
  (6, 'peter.sade@srca.org', 'Peter Sade', 'field', '$argon2id$v=19$m2Yp5d', 'enc:JBSWY3DP06', true, 3, true, '2026-09-01 08:00', '2026-01-15 09:00', '2026-01-15 09:00');

INSERT INTO project (project_id, pillar_id, name, slug, summary, province_id, latitude, longitude, start_date, status, is_public, created_at, updated_at) VALUES
  (1, 1, 'Tanagai School Library', 'tanagai-school-library', 'Stocking a school library and training two teacher-librarians.', 1, -9.441, 159.902, '2025-08-04', 'active', true, '2025-08-04 09:00', '2025-08-04 09:00'),
  (2, 2, 'Auki Water Tanks', 'auki-water-tanks', 'Rainwater tanks for 4 villages near Auki.', 2, -8.7676, 160.7034, '2025-11-10', 'active', true, '2025-11-10 09:00', '2025-11-10 09:00'),
  (3, 2, 'Gizo Shelter Repair', 'gizo-shelter-repair', 'Cyclone-proof roofing for 12 homes.', 3, -8.103, 156.8419, '2026-02-02', 'planning', false, '2026-02-02 09:00', '2026-02-02 09:00'),
  (4, 3, 'Honiara Business Incubator', 'honiara-business-incubator', 'Training and start-up support for SRCA businesses.', 1, -9.4319, 159.9556, '2025-07-01', 'active', true, '2025-07-01 09:00', '2025-07-01 09:00');

INSERT INTO university_project (uproject_id, pillar_id, title, problem_statement, skills_needed, funding_usd, apply_by, status, created_at, updated_at) VALUES
  (1, 2, 'Offline Water Tank Monitor', 'Field staff can''t tell when a tank runs low without visiting.', 'IoT, React, low-power design', 3000, '2026-09-30', 'funded', '2026-08-15 09:00', '2026-09-09 10:00'),
  (2, 3, 'Bakery Inventory App', 'The bakery runs out of flour without warning.', 'Mobile web, offline sync', 2000, '2026-10-15', 'open', '2026-08-15 09:00', '2026-09-09 10:00');

INSERT INTO audit_log (audit_id, user_id, action, table_name, record_id, details, ip_address, created_at) VALUES
  (1, 1, 'export', 'contact', 'ALL', '{"rows":5,"format":"csv"}', '203.0.113.24', '2026-09-15 08:10'),
  (2, 1, 'update', 'field_session', '4f3e2d1c-0b9a-4876-9543-210fedcba903', '{"revoked":true}', '203.0.113.24', '2026-09-14 09:00'),
  (3, 2, 'approve', 'field_entry', '7c1e4a2b-3d5f-4a81-9b2c-0e1f2a3b4c01', '{"review_status":"approved"}', '198.51.100.7', '2026-09-09 14:05'),
  (4, 2, 'publish', 'content_version', '2', '{"block":"about/history"}', '198.51.100.7', '2026-09-03 11:20');

INSERT INTO field_session (session_id, device_id, user_id, device_label, token_hash, created_at, last_seen_at, expires_at, revoked_at, revoked_by) VALUES
  ('4f3e2d1c-0b9a-4876-9543-210fedcba901', 'a0b1c2d3-e4f5-4a6b-8c7d-9e0f1a2b3c01', 4, 'John''s Samsung A05', '9f2c41e0', '2026-08-20 07:00', '2026-09-10 08:00', '2026-09-19 07:00', NULL, NULL),
  ('4f3e2d1c-0b9a-4876-9543-210fedcba902', 'a0b1c2d3-e4f5-4a6b-8c7d-9e0f1a2b3c02', 5, 'Grace''s Tecno Spark', '3b7d92a5', '2026-08-25 08:10', '2026-09-11 19:21', '2026-09-24 08:10', NULL, NULL),
  ('4f3e2d1c-0b9a-4876-9543-210fedcba903', 'a0b1c2d3-e4f5-4a6b-8c7d-9e0f1a2b3c03', 6, 'Peter''s Itel A70', 'c81e5f06', '2026-09-01 08:00', '2026-09-13 16:05', '2026-10-01 08:00', '2026-09-14 09:00', 1);

INSERT INTO consent_record (consent_id, person_name, is_minor, guardian_name, method, allow_website, allow_newsletter, evidence_s3_key, given_at, recorded_by, withdrawn_at, withdrawn_by, withdrawn_reason) VALUES
  ('c3a5e7f9-1b2d-4f60-a8c1-2d3e4f5a6b01', 'Agnes Bora', false, NULL, 'signed_paper', true, true, 'consent/01.jpg', '2026-09-08 10:25', 4, NULL, NULL, NULL),
  ('c3a5e7f9-1b2d-4f60-a8c1-2d3e4f5a6b02', 'Lily Bora', true, 'Agnes Bora', 'signed_paper', true, false, 'consent/02.jpg', '2026-09-08 10:26', 4, NULL, NULL, NULL),
  ('c3a5e7f9-1b2d-4f60-a8c1-2d3e4f5a6b03', 'Joseph Kana', false, NULL, 'thumbprint', true, true, 'consent/03.jpg', '2026-09-13 12:50', 6, '2026-09-15 09:00', 1, 'Asked us to remove his photo.');

ALTER TABLE contact DISABLE TRIGGER contact_status_log;
INSERT INTO contact (contact_id, email, first_name, last_name, phone, org_id, role_title, country_code, state_region, contact_type, status, owner_user_id, consent_to_contact, consent_at, newsletter_opt_in, unsubscribed_at, unsubscribe_token, public_thanks_ok, created_at, updated_at) VALUES
  (1, 'success+sarah.nguyen@simulator.amazonses.com', 'Sarah', 'Nguyen', '+1 801-555-0142', NULL, NULL, 'US', 'Utah', 'donor', 'partner_donor', 2, true, '2026-09-02 19:41', true, NULL, 'cd9e428f-a3ba-5d45-ae6d-dac62a63acdb', true, '2026-09-02 19:41', '2026-09-02 19:41'),
  (2, 'maya.patel@pacifichope.org', 'Maya', 'Patel', '+1 415-555-0198', 1, 'Grants Director', 'US', 'California', 'funder', 'in_conversation', 1, true, '2026-09-05 16:20', false, NULL, '414fc2ae-de76-5b95-90b2-87943ff7b215', true, '2026-09-05 16:20', '2026-09-05 16:20'),
  (3, 'success+tlarsen@simulator.amazonses.com', 'Thomas', 'Larsen', '+1 801-555-0177', 2, 'Professor', 'US', 'Utah', 'university', 'partner_donor', 2, true, '2026-09-06 13:02', true, NULL, '45265384-a1ff-50c0-b820-8f83ea1b207f', true, '2026-09-06 13:02', '2026-09-06 13:02'),
  (4, 'tom@reedlogistics.com', 'Tom', 'Reed', '+1 512-555-0110', 3, 'Owner', 'US', 'Texas', 'business', 'new', 1, true, '2026-09-10 11:45', false, NULL, '4341624c-f66a-55d3-8e11-277461619e69', false, '2026-09-10 11:45', '2026-09-10 11:45'),
  (5, 'winbig@promo-blast.net', 'Ray', 'Smith', NULL, NULL, NULL, 'US', 'Florida', 'other', 'closed', NULL, true, '2026-09-11 03:12', false, NULL, '6d6412d6-3e7c-5769-8bf2-51f29aa3ad34', false, '2026-09-11 03:12', '2026-09-11 03:12'),
  (6, 'ana.fifita@wasatch.edu', 'Ana', 'Fifita', NULL, 2, 'Student team lead', 'US', 'Utah', 'university', 'new', 2, true, '2026-09-18 09:20', false, NULL, '8b0f3c61-2d4e-5a7b-9c1d-3e5f7a9b1c2d', false, '2026-09-18 09:20', '2026-09-18 09:20');
ALTER TABLE contact ENABLE TRIGGER contact_status_log;

INSERT INTO alert (alert_id, rule_id, entity_type, entity_id, message, created_at, resolved_at, resolved_by) VALUES
  (1, 8, 'field_entry', '7c1e4a2b-3d5f-4a81-9b2c-0e1f2a3b4c03', 'Grace''s Auki Water Tanks entry has waited more than 3 days for review.', '2026-09-14 08:00', NULL, NULL),
  (2, 4, 'sync_conflict', '1', 'Two versions of the Auki Water Tanks entry; an admin needs to choose one.', '2026-09-11 19:21', '2026-09-12 09:45', 2),
  (3, 1, 'inquiry', '5', 'No staff response to Tom Reed after 5 business days.', '2026-09-17 08:00', NULL, NULL),
  (4, 1, 'inquiry', '2', 'No staff response to Sarah Nguyen after 5 business days.', '2026-09-19 08:00', '2026-09-19 10:00', 2);

INSERT INTO ai_digest (digest_id, period_start, period_end, summary_text, model_id, requested_by, created_at) VALUES
  (1, '2026-09-01', '2026-09-07', '3 new inquiries; 1 entry approved; bakery revenue SBD 18,400.', 'claude-haiku-4-5', 1, '2026-09-08 07:00'),
  (2, '2026-09-08', '2026-09-14', '3 inquiries (1 spam); 2 sync conflicts; Peter''s phone revoked.', 'claude-haiku-4-5', 2, '2026-09-15 07:00');

INSERT INTO newsletter (newsletter_id, period_start, period_end, subject, body_html, status, ai_generated, approved_by, approved_at, sent_at, created_at) VALUES
  (1, '2026-09-01', '2026-09-14', 'SRCA update: September 1-14', '<p>42 students used the new Tanagai library; Honiara Bakery earned SBD 18,400 in August.</p>', 'sent', true, 2, '2026-09-15 16:00', '2026-09-16 07:00', '2026-09-15 09:00'),
  (2, '2026-09-15', '2026-09-28', 'SRCA update: September 15-28', '<p>12 Gizo roofs measured for cyclone repairs.</p>', 'draft', true, NULL, NULL, NULL, '2026-09-29 09:00');

INSERT INTO content_version (version_id, block_id, body, status, created_by, created_at, published_by, published_at) VALUES
  (1, (SELECT block_id FROM content_block WHERE page_key = 'home' AND block_key = 'hero_title'), 'Our Mission', 'published', 2, '2026-08-30 10:00', 1, '2026-08-30 12:00'),
  (2, (SELECT block_id FROM content_block WHERE page_key = 'home' AND block_key = 'hero_title'), 'Rise and care, together', 'draft', 2, '2026-09-12 15:00', NULL, NULL),
  (3, (SELECT block_id FROM content_block WHERE page_key = 'about' AND block_key = 'history'), 'Corey and Janis Lindley have spent decades helping families build lives of dignity and self-reliance. While serving an 18-month mission for The Church of Jesus Christ of Latter-day Saints in the Solomon Islands, they saw needs in education, housing, and livelihoods. With support from Solomon Islanders, they founded Solomon Rise and Care Association in 2025 and continue to fund its work.', 'published', 2, '2026-09-01 09:00', 2, '2026-09-03 11:20'),
  (4, (SELECT block_id FROM content_block WHERE page_key = 'contact' AND block_key = 'intro'), 'Get in touch with the Honiara team to ask about giving, propose a partnership, or learn more about our work.', 'published', 2, '2026-08-28 10:00', 2, '2026-08-28 10:30'),
  (5, (SELECT block_id FROM content_block WHERE page_key = 'home' AND block_key = 'mission'), 'To uplift families in the Solomon Islands by bridging the gap between need and opportunity, empowering lives of dignity, faith, and self-reliance.', 'published', 1, '2026-08-30 10:05', 1, '2026-08-30 12:00'),
  (6, (SELECT block_id FROM content_block WHERE page_key = 'give' AND block_key = 'intro'), 'Your support helps families in the Solomon Islands with school fees and supplies, clean water, safer homes, food assistance, and opportunities to earn a living.', 'published', 2, '2026-09-02 09:00', 1, '2026-09-02 12:00');

INSERT INTO governance_document (document_id, title, doc_type, fiscal_year, s3_key, file_bytes, is_public, uploaded_by, published_at) VALUES
  (1, '2025 Annual Report', 'annual_report', 2025, 'docs/annual-2025.pdf', 2400000, false, 1, '2026-02-15 10:00'),
  (2, 'SRCA Constitution', 'governance', 2025, 'docs/constitution.pdf', 380000, false, 1, '2025-07-01 09:00'),
  (3, 'Charitable Trust Certificate', 'legal', 2025, 'docs/trust-cert.pdf', 150000, false, 1, '2025-07-01 09:05'),
  (4, 'Board Minutes 2026 Q2', 'governance', 2026, 'docs/minutes-2026q2.pdf', 210000, false, 2, NULL);

INSERT INTO playbook_card (card_id, card_code, topic, sort_order, version, is_active, updated_by, updated_at) VALUES
  (1, 'PRICE-01', 'pricing', 1, 2, true, 2, '2026-08-15 10:00'),
  (2, 'CASH-02', 'cash_flow', 2, 1, true, 2, '2026-08-15 10:05');

INSERT INTO business (business_id, project_id, pillar_id, name, slug, what_it_does, province_id, latitude, longitude, start_date, self_sustain_target_sbd, target_date, status, is_public, created_at, updated_at) VALUES
  (1, 4, 3, 'Honiara Bakery', 'honiara-bakery', 'Bakes bread and buns for schools and shops.', 1, -9.428, 159.949, '2025-07-01', 16000, '2026-12-31', 'operating', true, '2025-07-01 09:00', '2025-07-01 09:00'),
  (2, 4, 3, 'Auki Sewing Co-op', 'auki-sewing-coop', 'Sews school uniforms and bags.', 2, -8.77, 160.7, '2025-10-15', 9000, '2027-06-30', 'operating', true, '2025-10-15 09:00', '2025-10-15 09:00'),
  (3, 4, 3, 'Gizo Coconut Oil', 'gizo-coconut-oil', 'Presses virgin coconut oil for local markets.', 3, -8.099, 156.837, '2026-03-01', 6000, '2027-12-31', 'startup', false, '2026-03-01 09:00', '2026-03-01 09:00');

INSERT INTO business_version (version_id, business_id, what_it_does, status, created_by, created_at, published_by, published_at) VALUES
  (1, 1, 'Bakes bread for schools.', 'archived', 2, '2026-08-20 10:00', 1, '2026-08-21 09:00'),
  (2, 1, 'Bakes bread and buns for schools and shops.', 'published', 2, '2026-09-05 14:00', 1, '2026-09-06 08:30'),
  (3, 2, 'Sews school uniforms and bags.', 'published', 2, '2026-08-28 11:00', 2, '2026-08-28 15:00'),
  (4, 2, 'Sews school uniforms, bags and reusable pads.', 'draft', 2, '2026-09-12 16:00', NULL, NULL);

INSERT INTO sync_log (sync_id, session_id, started_at, finished_at, entries_received, entries_new, entries_duplicate, entries_updated, conflicts_created, photos_confirmed) VALUES
  (1, '4f3e2d1c-0b9a-4876-9543-210fedcba901', '2026-09-01 18:02', '2026-09-01 18:03', 1, 1, 0, 0, 0, 0),
  (2, '4f3e2d1c-0b9a-4876-9543-210fedcba901', '2026-09-08 17:40', '2026-09-08 17:42', 2, 1, 1, 0, 0, 2),
  (3, '4f3e2d1c-0b9a-4876-9543-210fedcba901', '2026-09-10 07:59', '2026-09-10 08:00', 1, 1, 0, 0, 0, 0),
  (4, '4f3e2d1c-0b9a-4876-9543-210fedcba902', '2026-09-10 18:20', '2026-09-10 18:24', 1, 1, 0, 0, 0, 1),
  (5, '4f3e2d1c-0b9a-4876-9543-210fedcba902', '2026-09-11 19:20', '2026-09-11 19:21', 2, 1, 0, 1, 2, 0),
  (6, '4f3e2d1c-0b9a-4876-9543-210fedcba903', '2026-09-13 16:00', '2026-09-13 16:05', 1, 1, 0, 0, 0, 1);

INSERT INTO project_supporter (project_id, contact_id, relationship, receives_updates, since) VALUES
  (1, 1, 'donor', true, '2026-09-10'),
  (1, 3, 'partner', true, '2026-09-09'),
  (2, 2, 'funder', true, '2026-09-14'),
  (4, 4, 'partner', false, '2026-09-10');

INSERT INTO contact_status_history (history_id, contact_id, from_status, to_status, changed_by, changed_at) VALUES
  (1, 1, 'New', 'Contacted', 2, '2026-09-03 10:15'),
  (2, 1, 'Contacted', 'Partner/Donor', 2, '2026-09-10 16:00'),
  (3, 2, 'New', 'Contacted', 1, '2026-09-07 09:00'),
  (4, 2, 'Contacted', 'In conversation', 1, '2026-09-14 10:00'),
  (5, 3, 'New', 'Contacted', 2, '2026-09-08 15:30'),
  (6, 3, 'Contacted', 'Partner/Donor', 2, '2026-09-09 11:00'),
  (7, 5, 'New', 'Closed', 2, '2026-09-11 08:00');

INSERT INTO contact_note (note_id, contact_id, author_id, body, created_at) VALUES
  (1, 1, 2, 'Called Sarah; she wants to fund Tanagai library books.', '2026-09-03 10:20'),
  (2, 1, 2, 'Second inquiry: interested in mentoring the bakery.', '2026-09-19 10:05'),
  (3, 2, 1, 'Sent proposal template; call booked for 9/16.', '2026-09-07 09:05'),
  (4, 3, 2, 'Two capstone teams interested.', '2026-09-08 15:35');

INSERT INTO inquiry (inquiry_id, contact_id, inquiry_type, giving_range, university_program, message, source_page, is_spam, ip_hash, submitted_at, auto_reply_sent_at, first_response_at) VALUES
  (1, 1, 'donor', '$1k-$5k', NULL, 'I''d like to sponsor school books for a year.', '/get-involved/donors', false, 'a3f9c2e1', '2026-09-02 19:41', '2026-09-02 19:41', '2026-09-03 10:15'),
  (2, 1, 'donor', '$1k-$5k', NULL, 'Could I mentor one of the bakery owners remotely?', '/our-businesses', false, 'a3f9c2e1', '2026-09-12 08:30', '2026-09-12 08:30', '2026-09-19 10:00'),
  (3, 2, 'funder', '$25k+', NULL, 'Our foundation funds clean-water projects in Melanesia. Please send a proposal.', '/get-involved/funders', false, '7b21d0f4', '2026-09-05 16:20', '2026-09-05 16:20', '2026-09-07 09:00'),
  (4, 3, 'university', NULL, 'Wasatch University - Information Systems', 'Our capstone teams want to apply for the water-tank monitor project.', '/get-involved/universities', false, 'c94e8a37', '2026-09-06 13:02', '2026-09-06 13:02', '2026-09-08 15:30'),
  (5, 4, 'business', NULL, NULL, 'We can ship donated sewing machines to Honiara.', '/get-involved/businesses', false, 'e5d1b9a2', '2026-09-10 11:45', '2026-09-10 11:45', NULL),
  (6, 5, 'other', NULL, NULL, 'Cheap SEO backlinks!!! Click here', '/contact', true, '0f7c3e9d', '2026-09-11 03:12', NULL, NULL),
  (7, 3, 'university', NULL, 'Wasatch University - Information Systems', 'A second team would like the bakery inventory project.', '/contact', false, 'c94e8a37', '2026-09-14 15:00', '2026-09-14 15:00', NULL),
  (8, 6, 'university', NULL, 'Wasatch University - Computer Science', 'Our team of five has built offline-first apps before and would love the bakery project.', '/contact', false, 'b2a71e05', '2026-09-18 09:20', '2026-09-18 09:20', NULL);

-- Each application is linked to the contact-form inquiry it came in with
-- (migration 004), so staff review it on /admin/inquiries/:id.
INSERT INTO university_application (application_id, uproject_id, contact_id, team_size, proposal, status, submitted_at, inquiry_id, decided_by, decided_at, decision_note) VALUES
  (1, 1, 3, 4, 'Solar-powered level sensor that sends SMS alerts.', 'approved', '2026-09-09 10:00', 4, 1, '2026-09-14 09:00', 'Highest score; the team has built sensors before.'),
  (2, 2, 3, 3, 'Offline stock counter built as a PWA.', 'submitted', '2026-09-14 15:00', 7, NULL, NULL, NULL),
  (3, 2, 6, 5, 'A phone app that counts flour and sugar with a barcode scan and warns two weeks before stock runs out, working offline.', 'submitted', '2026-09-18 09:20', 8, NULL, NULL, NULL);

INSERT INTO application_score (score_id, application_id, criterion_id, reviewer_id, score, comment, scored_at) VALUES
  (1, 1, 1, 2, 8, 'Tight but doable.', '2026-09-12 14:00'),
  (2, 1, 2, 2, 9, NULL, '2026-09-12 14:00'),
  (3, 1, 3, 2, 4, NULL, '2026-09-12 14:00'),
  (4, 1, 1, 1, 9, NULL, '2026-09-13 10:00'),
  (5, 1, 2, 1, 9, 'Saves many trips.', '2026-09-13 10:00'),
  (6, 1, 3, 1, 5, NULL, '2026-09-13 10:00'),
  (7, 2, 1, 2, 7, NULL, '2026-09-16 11:00'),
  (8, 2, 2, 2, 8, NULL, '2026-09-16 11:00'),
  (9, 2, 3, 2, 4, NULL, '2026-09-16 11:00'),
  -- The two newer criteria (4 Fit with SRCA's pillars, 5 Sustainability).
  (10, 1, 4, 2, 5, NULL, '2026-09-12 14:00'),
  (11, 1, 5, 2, 4, NULL, '2026-09-12 14:00'),
  (12, 1, 4, 1, 5, NULL, '2026-09-13 10:00'),
  (13, 1, 5, 1, 4, NULL, '2026-09-13 10:00'),
  (14, 2, 4, 2, 4, NULL, '2026-09-16 11:00'),
  (15, 2, 5, 2, 3, 'Who maintains it after?', '2026-09-16 11:00'),
  (16, 2, 1, 1, 6, NULL, '2026-09-17 10:00'),
  (17, 2, 2, 1, 7, NULL, '2026-09-17 10:00'),
  (18, 2, 3, 1, 3, NULL, '2026-09-17 10:00'),
  (19, 2, 4, 1, 4, NULL, '2026-09-17 10:00'),
  (20, 2, 5, 1, 3, NULL, '2026-09-17 10:00'),
  (21, 3, 1, 2, 8, NULL, '2026-09-19 11:00'),
  (22, 3, 2, 2, 9, 'Two-week warning is exactly what the bakery asked for.', '2026-09-19 11:00'),
  (23, 3, 3, 2, 5, NULL, '2026-09-19 11:00'),
  (24, 3, 4, 2, 5, NULL, '2026-09-19 11:00'),
  (25, 3, 5, 2, 4, NULL, '2026-09-19 11:00'),
  (26, 3, 1, 1, 8, NULL, '2026-09-20 09:30'),
  (27, 3, 2, 1, 8, NULL, '2026-09-20 09:30'),
  (28, 3, 3, 1, 5, NULL, '2026-09-20 09:30'),
  (29, 3, 4, 1, 4, NULL, '2026-09-20 09:30'),
  (30, 3, 5, 1, 4, 'Plan a training day for bakery staff.', '2026-09-20 09:30');

INSERT INTO milestone (milestone_id, application_id, milestone_no, title, due_date, funding_usd, status, funds_released_at, released_by, progress_report, report_submitted_at, report_approved_by, report_approved_at) VALUES
  (1, 1, 1, 'Project plan and parts list', '2026-09-20', 500, 'released', '2026-09-21 09:00', 1, 'Plan and parts list submitted.', '2026-09-19 17:00', 2, '2026-09-20 10:00'),
  (2, 1, 2, 'Working prototype', '2026-10-31', 1500, 'open', NULL, NULL, NULL, NULL, NULL, NULL),
  (3, 1, 3, 'Field test in Auki', '2026-12-15', 1000, 'open', NULL, NULL, NULL, NULL, NULL, NULL);

INSERT INTO fund_allocation (allocation_id, fiscal_year, category, pillar_id, amount_usd, source_document_id) VALUES
  (1, 2025, 'program', 1, 42000, 1),
  (2, 2025, 'program', 2, 61000, 1),
  (3, 2025, 'program', 3, 55000, 1),
  (4, 2025, 'admin', NULL, 22000, 1);

INSERT INTO playbook_card_text (card_id, lang, title, problem_signs, what_to_say, exercise) VALUES
  (1, 'pis', 'Setem praes', 'Salem lus; no mani for baem samting', 'Iumi ademap kost blong wanfala samting.', 'Kaontem kost blong wanfala samting.'),
  (2, 'pis', 'Plan for slou wik', 'Mani finis bifor pei', 'Iumi planem mani for fofala wik.', 'Mekem plan blong mani for 4 wik.'),
  (2, 'en', 'Planning for slow weeks', 'Cash runs out before payday', 'Let''s plan the next four weeks of cash.', 'Make a 4-week cash plan.');

INSERT INTO field_entry (entry_id, project_id, business_id, session_id, entry_type, entry_date, people_served, latitude, longitude, location_source, gps_accuracy_m, note, recorded_by, recorded_at, synced_at, review_status, reviewed_by, reviewed_at, review_note, feature_in_newsletter, updated_by, version, payload_sha256, updated_at) VALUES
  ('7c1e4a2b-3d5f-4a81-9b2c-0e1f2a3b4c01', 1, NULL, '4f3e2d1c-0b9a-4876-9543-210fedcba901', 'visit', '2026-09-08', 42, -9.4412, 159.9018, 'gps', 8, 'Delivered 120 books; library now open 3 days a week.', 4, '2026-09-08 10:30', '2026-09-08 17:41', 'approved', 2, '2026-09-09 14:05', 'Great photos.', true, 4, 1, '5d41402a', '2026-09-09 14:05'),
  ('7c1e4a2b-3d5f-4a81-9b2c-0e1f2a3b4c02', NULL, 1, '4f3e2d1c-0b9a-4876-9543-210fedcba901', 'business_metrics', '2026-09-01', NULL, -9.4281, 159.9491, 'gps', 12.5, 'August numbers from the ledger.', 4, '2026-09-01 17:50', '2026-09-01 18:03', 'approved', 2, '2026-09-02 09:30', NULL, true, 4, 1, '7d793037', '2026-09-02 09:30'),
  ('7c1e4a2b-3d5f-4a81-9b2c-0e1f2a3b4c03', 2, NULL, '4f3e2d1c-0b9a-4876-9543-210fedcba902', 'people_served', '2026-09-10', 180, -8.769, 160.705, 'gps', 15, 'Tank 3 installed at Gwaunaru''u village.', 5, '2026-09-10 11:15', '2026-09-10 18:22', 'pending', NULL, NULL, NULL, false, 2, 3, '2c26b46b', '2026-09-10 18:22'),
  ('7c1e4a2b-3d5f-4a81-9b2c-0e1f2a3b4c04', NULL, 2, '4f3e2d1c-0b9a-4876-9543-210fedcba902', 'business_metrics', '2026-09-11', NULL, -8.7702, 160.7001, 'gps', 30, 'August sales.', 5, '2026-09-11 08:00', '2026-09-11 19:21', 'pending', NULL, NULL, NULL, false, 5, 1, 'fcde2b2e', '2026-09-11 19:21'),
  ('7c1e4a2b-3d5f-4a81-9b2c-0e1f2a3b4c05', NULL, 2, '4f3e2d1c-0b9a-4876-9543-210fedcba901', 'business_metrics', '2026-09-09', NULL, -8.7703, 160.7002, 'gps', 250, 'Recorded during training visit.', 4, '2026-09-09 15:00', '2026-09-10 08:00', 'rejected', 2, '2026-09-12 10:00', 'Duplicate of Grace''s August entry.', false, 4, 1, '9f86d081', '2026-09-12 10:00'),
  ('7c1e4a2b-3d5f-4a81-9b2c-0e1f2a3b4c06', 3, NULL, '4f3e2d1c-0b9a-4876-9543-210fedcba903', 'visit', '2026-09-13', 12, -8.1035, 156.842, 'gps', 9, 'Measured 12 roofs for repair.', 6, '2026-09-13 13:00', '2026-09-13 16:05', 'approved', 1, '2026-09-14 10:00', NULL, false, 6, 1, 'e7f6c011', '2026-09-14 10:00');

INSERT INTO coach_question (question_id, asked_by, business_id, lang, question_text, answer_text, helpful, asked_at, answered_at, seen_at) VALUES
  ('9e8d7c6b-5a49-4382-a1b0-c9d8e7f6a501', 5, 2, 'pis', 'Hao nao mi save setem praes blong uniform?', 'Ademap kost blong kaleko, tred an wages, then ademap 20 pesen.', true, '2026-09-11 08:30', '2026-09-11 19:22', '2026-09-12 07:10'),
  ('9e8d7c6b-5a49-4382-a1b0-c9d8e7f6a502', 4, 1, 'en', 'Sales drop at the end of each month. What should we do?', 'Plan cash for slow weeks and offer a small school-order discount.', NULL, '2026-09-08 11:00', '2026-09-08 17:42', NULL);

INSERT INTO inquiry_pillar (inquiry_id, pillar_id) VALUES
  (1, 1),
  (1, 2),
  (2, 3),
  (3, 2),
  (4, 1),
  (4, 3),
  (5, 3),
  (6, 1),
  (7, 3),
  (8, 3);

INSERT INTO inquiry_support_type (inquiry_id, support_type_id) VALUES
  (1, 1),
  (2, 1),
  (2, 3),
  (3, 1),
  (4, 2),
  (4, 3),
  (5, 5),
  (5, 4),
  (6, 4);

INSERT INTO ai_triage (inquiry_id, model_id, suggested_type, suggested_pillar_id, suggested_value, suggested_owner_id, spam_flag, confidence, draft_reply, created_at) VALUES
  (1, 'claude-haiku-4-5', 'donor', 1, 'medium', 2, false, 0.92, 'Hi Sarah, thank you for offering to sponsor books...', '2026-09-02 19:42'),
  (2, 'claude-haiku-4-5', 'donor', 3, 'medium', 2, false, 0.88, 'Hi Sarah, we''d love your help mentoring...', '2026-09-12 08:31'),
  (3, 'claude-haiku-4-5', 'funder', 2, 'medium', 1, false, 0.81, 'Dear Maya, thank you for your interest in clean water...', '2026-09-05 16:21'),
  (4, 'claude-haiku-4-5', 'university', 1, 'high', 2, false, 0.95, 'Hi Professor Larsen, the project board is open...', '2026-09-06 13:03'),
  (5, 'claude-haiku-4-5', 'donor', 3, 'low', 2, false, 0.64, 'Hi Tom, thank you for your generous offer...', '2026-09-10 11:46'),
  (6, 'claude-haiku-4-5', 'other', 1, 'low', NULL, true, 0.97, NULL, '2026-09-11 03:13');

INSERT INTO business_metric (entry_id, reporting_month, employee_count, hours_worked, revenue_sbd, cogs_sbd, wages_sbd, other_costs_sbd, roadblocks) VALUES
  ('7c1e4a2b-3d5f-4a81-9b2c-0e1f2a3b4c02', '2026-08-01', 6, 912, 18400, 7200, 6000, 1100, 'Flour delivery was late twice.'),
  ('7c1e4a2b-3d5f-4a81-9b2c-0e1f2a3b4c04', '2026-08-01', 4, 520, 7600, 3100, 2800, 400, 'Generator fuel costs went up.'),
  ('7c1e4a2b-3d5f-4a81-9b2c-0e1f2a3b4c05', '2026-08-01', 4, 500, 7450, 3000, 2800, 400, NULL);

-- server_version / incoming_version are full snapshots in the shape the app
-- saves (lib/sync.js entrySnapshot; the phone copy is the synced payload).
INSERT INTO sync_conflict (conflict_id, conflict_type, entry_id, other_entry_id, server_version, incoming_version, incoming_from, detected_at, resolution, resolved_by, resolved_at) VALUES
  (1, 'same_entry', '7c1e4a2b-3d5f-4a81-9b2c-0e1f2a3b4c03', NULL,
   '{"entry_id": "7c1e4a2b-3d5f-4a81-9b2c-0e1f2a3b4c03", "entry_type": "people_served", "project_id": 2, "business_id": null, "entry_date": "2026-09-10", "people_served": 175, "latitude": -8.769, "longitude": 160.705, "gps_accuracy_m": 15, "location_source": "gps", "note": "Tank 3 installed at Gwaunaru''u village. Count checked against the village register.", "recorded_at": "2026-09-10T11:15:00+00:00", "recorded_by": 5, "review_status": "pending", "review_note": null, "version": 2, "payload_sha256": "1b4f0e98", "metrics": null, "story": null, "photos": [{"photo_id": "b9d10a7e-2f43-4c1d-8e5a-6f7b8c9d0e03", "has_people": false, "alt_text": "New 5,000-litre tank beside the church", "width_px": 1280, "height_px": 960, "file_bytes": 171500, "sha256": "a1f3039c", "upload_status": "uploaded", "consent_ids": []}]}',
   '{"entry_id": "7c1e4a2b-3d5f-4a81-9b2c-0e1f2a3b4c03", "base_version": 1, "entry_type": "people_served", "project_id": 2, "business_id": null, "entry_date": "2026-09-10", "people_served": 180, "latitude": -8.769, "longitude": 160.705, "gps_accuracy_m": 15, "location_source": "gps", "note": "Tank 3 installed at Gwaunaru''u village.", "recorded_at": "2026-09-10T11:15:00+00:00", "metrics": null, "story": null, "photos": [{"photo_id": "b9d10a7e-2f43-4c1d-8e5a-6f7b8c9d0e03", "width_px": 1280, "height_px": 960, "file_bytes": 171500, "sha256": "a1f3039c", "has_people": false, "alt_text": "New 5,000-litre tank beside the church", "consent_ids": []}], "payload_sha256": "2c26b46b"}',
   5, '2026-09-11 19:21', 'kept_incoming', 2, '2026-09-12 09:45'),
  (2, 'same_business_month', '7c1e4a2b-3d5f-4a81-9b2c-0e1f2a3b4c04', '7c1e4a2b-3d5f-4a81-9b2c-0e1f2a3b4c05',
   '{"entry_id": "7c1e4a2b-3d5f-4a81-9b2c-0e1f2a3b4c05", "entry_type": "business_metrics", "project_id": null, "business_id": 2, "entry_date": "2026-09-09", "people_served": null, "latitude": -8.7703, "longitude": 160.7002, "gps_accuracy_m": 250, "location_source": "gps", "note": "Recorded during training visit.", "recorded_at": "2026-09-09T15:00:00+00:00", "recorded_by": 4, "review_status": "pending", "review_note": null, "version": 1, "payload_sha256": "9f86d081", "metrics": {"reporting_month": "2026-08-01", "employee_count": 4, "hours_worked": 500, "revenue_sbd": 7450, "cogs_sbd": 3000, "wages_sbd": 2800, "other_costs_sbd": 400, "roadblocks": null}, "story": null, "photos": []}',
   '{"entry_id": "7c1e4a2b-3d5f-4a81-9b2c-0e1f2a3b4c04", "entry_type": "business_metrics", "project_id": null, "business_id": 2, "entry_date": "2026-09-11", "people_served": null, "latitude": -8.7702, "longitude": 160.7001, "gps_accuracy_m": 30, "location_source": "gps", "note": "August sales.", "recorded_at": "2026-09-11T08:00:00+00:00", "recorded_by": 5, "review_status": "pending", "review_note": null, "version": 1, "payload_sha256": "fcde2b2e", "metrics": {"reporting_month": "2026-08-01", "employee_count": 4, "hours_worked": 520, "revenue_sbd": 7600, "cogs_sbd": 3100, "wages_sbd": 2800, "other_costs_sbd": 400, "roadblocks": "Generator fuel costs went up."}, "story": null, "photos": []}',
   5, '2026-09-11 19:21', 'kept_incoming', 2, '2026-09-12 10:00');

INSERT INTO photo (photo_id, entry_id, s3_key, thumb_s3_key, width_px, height_px, sha256, has_people, file_bytes, alt_text, upload_status, is_withdrawn, withdrawn_at, withdrawn_by, created_at) VALUES
  ('b9d10a7e-2f43-4c1d-8e5a-6f7b8c9d0e01', '7c1e4a2b-3d5f-4a81-9b2c-0e1f2a3b4c01', 'field/2026/09/01.jpg', 'field/2026/09/01_t.jpg', 1280, 960, 'a1f3019c', true, 184320, 'Agnes Bora reads with students in the new library', 'uploaded', false, NULL, NULL, '2026-09-08 10:31'),
  ('b9d10a7e-2f43-4c1d-8e5a-6f7b8c9d0e02', '7c1e4a2b-3d5f-4a81-9b2c-0e1f2a3b4c01', 'field/2026/09/02.jpg', 'field/2026/09/02_t.jpg', 1280, 853, 'a1f3029c', false, 152100, 'Shelves filled with donated books', 'uploaded', false, NULL, NULL, '2026-09-08 10:33'),
  ('b9d10a7e-2f43-4c1d-8e5a-6f7b8c9d0e03', '7c1e4a2b-3d5f-4a81-9b2c-0e1f2a3b4c03', 'field/2026/09/03.jpg', 'field/2026/09/03_t.jpg', 1280, 960, 'a1f3039c', false, 171500, 'New 5,000-litre tank beside the church', 'uploaded', false, NULL, NULL, '2026-09-10 11:16'),
  ('b9d10a7e-2f43-4c1d-8e5a-6f7b8c9d0e04', '7c1e4a2b-3d5f-4a81-9b2c-0e1f2a3b4c06', 'field/2026/09/04.jpg', 'field/2026/09/04_t.jpg', 1280, 720, 'a1f3049c', true, 139800, 'Peter Sade with homeowner Joseph Kana', 'uploaded', true, '2026-09-15 09:00', 1, '2026-09-13 13:02');

INSERT INTO story (story_id, entry_id, title, body, language, status, published_by, published_at, created_at, updated_at) VALUES
  ('5a7b9c1d-3e5f-4a72-b9c0-1d2e3f4a5b01', '7c1e4a2b-3d5f-4a81-9b2c-0e1f2a3b4c01', 'New books for Tanagai', 'Head teacher Agnes Bora says students now borrow books every week.', 'en', 'published', 2, '2026-09-09 14:10', '2026-09-08 10:35', '2026-09-09 14:10'),
  ('5a7b9c1d-3e5f-4a72-b9c0-1d2e3f4a5b02', '7c1e4a2b-3d5f-4a81-9b2c-0e1f2a3b4c06', 'Safer roofs before cyclone season', 'Olketa famili long Gizo hapi tumas for niu ruf.', 'pis', 'draft', NULL, NULL, '2026-09-13 13:05', '2026-09-13 13:05');

INSERT INTO story_version (version_id, story_id, title, body, status, created_by, created_at, published_by, published_at) VALUES
  (1, '5a7b9c1d-3e5f-4a72-b9c0-1d2e3f4a5b01', 'Books arrive at Tanagai', 'First draft from John.', 'archived', 4, '2026-09-08 10:35', NULL, NULL),
  (2, '5a7b9c1d-3e5f-4a72-b9c0-1d2e3f4a5b01', 'New books for Tanagai', 'Head teacher Agnes Bora says students now borrow books every week.', 'published', 2, '2026-09-09 14:08', 2, '2026-09-09 14:10'),
  (3, '5a7b9c1d-3e5f-4a72-b9c0-1d2e3f4a5b02', 'Safer roofs before cyclone season', 'Olketa famili long Gizo hapi tumas for niu ruf.', 'draft', 6, '2026-09-13 13:05', NULL, NULL);

INSERT INTO email_log (email_id, template, to_address, contact_id, entry_id, subject, inquiry_id, newsletter_id, sent_by, body_text, ses_message_id, status, ai_drafted, approved_by, approved_at, sent_at, opened_at) VALUES
  (1, 'auto_reply', 'success+sarah.nguyen@simulator.amazonses.com', 1, NULL, 'Thanks for contacting SRCA', 1, NULL, NULL, 'Hi Sarah, thank you for reaching out. our team will reply within 2 business days.', '0100018f-aa01', 'sent', false, NULL, NULL, '2026-09-02 19:41', '2026-09-02 20:05'),
  (2, 'owner_alert', 'ruth.kelly@srca.org', 1, NULL, 'New donor inquiry: Sarah Nguyen', 1, NULL, NULL, 'A new donor inquiry was assigned to you.', '0100018f-aa02', 'sent', false, NULL, NULL, '2026-09-02 19:41', NULL),
  (3, 'staff_reply', 'maya.patel@pacifichope.org', 2, NULL, 'Proposal for Auki Water Tanks', 3, NULL, 1, 'Dear Maya, thank you for your interest. Attached is our proposal template...', '0100018f-ab07', 'sent', true, 1, '2026-09-07 08:58', '2026-09-07 09:00', '2026-09-07 09:40'),
  (4, 'newsletter', 'success+sarah.nguyen@simulator.amazonses.com', 1, NULL, 'SRCA update: September 1-14', NULL, 1, 2, '42 students used the new Tanagai library...', '0100018f-ac11', 'sent', true, 2, '2026-09-15 16:00', '2026-09-16 07:00', '2026-09-16 08:12'),
  (5, 'newsletter', 'success+tlarsen@simulator.amazonses.com', 3, NULL, 'SRCA update: September 1-14', NULL, 1, 2, '42 students used the new Tanagai library...', '0100018f-ac12', 'sent', true, 2, '2026-09-15 16:00', '2026-09-16 07:00', NULL),
  (6, 'entry_review', 'ruth.kelly@srca.org', NULL, '7c1e4a2b-3d5f-4a81-9b2c-0e1f2a3b4c03', 'Field entry waiting for review', NULL, NULL, NULL, 'Grace Tuhaika submitted a people-served entry for Auki Water Tanks.', '0100018f-ad03', 'sent', false, NULL, NULL, '2026-09-10 18:30', NULL);

INSERT INTO entry_ai (entry_id, summary, newsletter_score, model_id, call_id, created_at) VALUES
  ('7c1e4a2b-3d5f-4a81-9b2c-0e1f2a3b4c01', '42 students used the new library; 120 books delivered.', 9, 'claude-haiku-4-5', NULL, '2026-09-09 14:06'),
  ('7c1e4a2b-3d5f-4a81-9b2c-0e1f2a3b4c02', 'Bakery earned SBD 18,400 in August with 6 staff.', 7, 'claude-haiku-4-5', NULL, '2026-09-02 09:31'),
  ('7c1e4a2b-3d5f-4a81-9b2c-0e1f2a3b4c06', '12 roofs measured for cyclone repairs in Gizo.', 6, 'claude-haiku-4-5', NULL, '2026-09-14 10:01');

INSERT INTO newsletter_source (newsletter_id, entry_id) VALUES
  (1, '7c1e4a2b-3d5f-4a81-9b2c-0e1f2a3b4c01'),
  (1, '7c1e4a2b-3d5f-4a81-9b2c-0e1f2a3b4c02'),
  (2, '7c1e4a2b-3d5f-4a81-9b2c-0e1f2a3b4c06');

INSERT INTO ai_job (job_id, job_type, entry_id, question_id, newsletter_id, status, attempts, run_after, requested_by, created_at, started_at, finished_at, error) VALUES
  (1, 'entry_summary', '7c1e4a2b-3d5f-4a81-9b2c-0e1f2a3b4c01', NULL, NULL, 'done', 1, '2026-09-09 14:05', 2, '2026-09-09 14:05', '2026-09-09 14:05', '2026-09-09 14:06', NULL),
  (2, 'coach_answer', NULL, '9e8d7c6b-5a49-4382-a1b0-c9d8e7f6a501', NULL, 'done', 2, '2026-09-11 19:21', 5, '2026-09-11 08:30', '2026-09-11 19:21', '2026-09-11 19:22', 'First try failed: phone offline.'),
  (3, 'newsletter_draft', NULL, NULL, 1, 'done', 1, '2026-09-15 09:00', 2, '2026-09-15 09:00', '2026-09-15 09:00', '2026-09-15 09:01', NULL);

INSERT INTO coach_question_card (question_id, card_id) VALUES
  ('9e8d7c6b-5a49-4382-a1b0-c9d8e7f6a501', 1),
  ('9e8d7c6b-5a49-4382-a1b0-c9d8e7f6a501', 2),
  ('9e8d7c6b-5a49-4382-a1b0-c9d8e7f6a502', 2);

INSERT INTO ai_override (override_id, inquiry_id, field_name, staff_value, staff_id, created_at) VALUES
  (1, 3, 'value', 'high', 1, '2026-09-07 08:50'),
  (2, 5, 'type', 'business', 1, '2026-09-10 12:00'),
  (3, 5, 'owner', 'daniel.kelly@srca.org', 1, '2026-09-10 12:01');

INSERT INTO photo_consent (photo_id, consent_id) VALUES
  ('b9d10a7e-2f43-4c1d-8e5a-6f7b8c9d0e01', 'c3a5e7f9-1b2d-4f60-a8c1-2d3e4f5a6b01'),
  ('b9d10a7e-2f43-4c1d-8e5a-6f7b8c9d0e01', 'c3a5e7f9-1b2d-4f60-a8c1-2d3e4f5a6b02'),
  ('b9d10a7e-2f43-4c1d-8e5a-6f7b8c9d0e04', 'c3a5e7f9-1b2d-4f60-a8c1-2d3e4f5a6b03');

INSERT INTO story_consent (story_id, consent_id) VALUES
  ('5a7b9c1d-3e5f-4a72-b9c0-1d2e3f4a5b01', 'c3a5e7f9-1b2d-4f60-a8c1-2d3e4f5a6b01'),
  ('5a7b9c1d-3e5f-4a72-b9c0-1d2e3f4a5b02', 'c3a5e7f9-1b2d-4f60-a8c1-2d3e4f5a6b03');

INSERT INTO entry_ai_tag (entry_id, tag) VALUES
  ('7c1e4a2b-3d5f-4a81-9b2c-0e1f2a3b4c01', 'education'),
  ('7c1e4a2b-3d5f-4a81-9b2c-0e1f2a3b4c01', 'library'),
  ('7c1e4a2b-3d5f-4a81-9b2c-0e1f2a3b4c01', 'children'),
  ('7c1e4a2b-3d5f-4a81-9b2c-0e1f2a3b4c02', 'job_creation'),
  ('7c1e4a2b-3d5f-4a81-9b2c-0e1f2a3b4c02', 'revenue'),
  ('7c1e4a2b-3d5f-4a81-9b2c-0e1f2a3b4c06', 'shelter'),
  ('7c1e4a2b-3d5f-4a81-9b2c-0e1f2a3b4c06', 'cyclone');

-- Move each id sequence past the sample ids so new rows do not collide.
SELECT setval(pg_get_serial_sequence('organization', 'org_id'), (SELECT MAX(org_id) FROM organization));
SELECT setval(pg_get_serial_sequence('ai_call_log', 'call_id'), (SELECT MAX(call_id) FROM ai_call_log));
SELECT setval(pg_get_serial_sequence('content_block', 'block_id'), (SELECT MAX(block_id) FROM content_block));
SELECT setval(pg_get_serial_sequence('team_member', 'team_member_id'), (SELECT MAX(team_member_id) FROM team_member));
SELECT setval(pg_get_serial_sequence('app_user', 'user_id'), (SELECT MAX(user_id) FROM app_user));
SELECT setval(pg_get_serial_sequence('project', 'project_id'), (SELECT MAX(project_id) FROM project));
SELECT setval(pg_get_serial_sequence('university_project', 'uproject_id'), (SELECT MAX(uproject_id) FROM university_project));
SELECT setval(pg_get_serial_sequence('audit_log', 'audit_id'), (SELECT MAX(audit_id) FROM audit_log));
SELECT setval(pg_get_serial_sequence('contact', 'contact_id'), (SELECT MAX(contact_id) FROM contact));
SELECT setval(pg_get_serial_sequence('alert', 'alert_id'), (SELECT MAX(alert_id) FROM alert));
SELECT setval(pg_get_serial_sequence('ai_digest', 'digest_id'), (SELECT MAX(digest_id) FROM ai_digest));
SELECT setval(pg_get_serial_sequence('newsletter', 'newsletter_id'), (SELECT MAX(newsletter_id) FROM newsletter));
SELECT setval(pg_get_serial_sequence('content_version', 'version_id'), (SELECT MAX(version_id) FROM content_version));
SELECT setval(pg_get_serial_sequence('governance_document', 'document_id'), (SELECT MAX(document_id) FROM governance_document));
SELECT setval(pg_get_serial_sequence('playbook_card', 'card_id'), (SELECT MAX(card_id) FROM playbook_card));
SELECT setval(pg_get_serial_sequence('business', 'business_id'), (SELECT MAX(business_id) FROM business));
SELECT setval(pg_get_serial_sequence('business_version', 'version_id'), (SELECT MAX(version_id) FROM business_version));
SELECT setval(pg_get_serial_sequence('sync_log', 'sync_id'), (SELECT MAX(sync_id) FROM sync_log));
SELECT setval(pg_get_serial_sequence('contact_status_history', 'history_id'), (SELECT MAX(history_id) FROM contact_status_history));
SELECT setval(pg_get_serial_sequence('contact_note', 'note_id'), (SELECT MAX(note_id) FROM contact_note));
SELECT setval(pg_get_serial_sequence('inquiry', 'inquiry_id'), (SELECT MAX(inquiry_id) FROM inquiry));
SELECT setval(pg_get_serial_sequence('university_application', 'application_id'), (SELECT MAX(application_id) FROM university_application));
SELECT setval(pg_get_serial_sequence('application_score', 'score_id'), (SELECT MAX(score_id) FROM application_score));
SELECT setval(pg_get_serial_sequence('milestone', 'milestone_id'), (SELECT MAX(milestone_id) FROM milestone));
SELECT setval(pg_get_serial_sequence('fund_allocation', 'allocation_id'), (SELECT MAX(allocation_id) FROM fund_allocation));
SELECT setval(pg_get_serial_sequence('sync_conflict', 'conflict_id'), (SELECT MAX(conflict_id) FROM sync_conflict));
SELECT setval(pg_get_serial_sequence('story_version', 'version_id'), (SELECT MAX(version_id) FROM story_version));
SELECT setval(pg_get_serial_sequence('email_log', 'email_id'), (SELECT MAX(email_id) FROM email_log));
SELECT setval(pg_get_serial_sequence('ai_job', 'job_id'), (SELECT MAX(job_id) FROM ai_job));
SELECT setval(pg_get_serial_sequence('ai_override', 'override_id'), (SELECT MAX(override_id) FROM ai_override));
COMMIT;
