-- 010: the public site's text and structured info, editable from the admin
-- (lib/public-blocks.js, lib/public-site.js, routes/admin-public-site.js).
-- Owner: Michael. Safe to run more than once.
--
-- 1. Page text blocks for the main text on each public page. The donor-site
--    pages mark each one with <span data-block="page.block">built-in text</span>;
--    until a version is published, the page keeps its built-in text.
-- 2. Show/hide and photo columns for team_member, a logo for partner
--    organizations (organization.is_public_partner already exists and is the
--    "show as partner" flag), and updated_at stamps.
-- 3. Demo rows that look real (Daniel and Ruth Kelly, fake partners and
--    documents) are replaced or hidden. Exact old values are matched, so a
--    row staff have edited is left alone.
-- 4. Grants for the app's role on RDS.
BEGIN;

-- 1. Page text blocks ----------------------------------------------------
INSERT INTO content_block (page_key, block_key, label, max_length) VALUES
  ('home', 'hero_title', 'Home: main heading', 80),
  ('home', 'mission', 'Home: mission statement', 300),
  ('about', 'history', 'About: our history (founders)', 1200),
  ('about', 'who_we_serve', 'About and Home: who we serve', 400),
  ('our_work', 'education_intro', 'Education: intro', 300),
  ('our_work', 'basic_needs_intro', 'Basic needs: intro', 300),
  ('our_work', 'job_creation_intro', 'Job creation: intro', 300),
  ('accountability', 'intro', 'Accountability: how funds are used', 400),
  ('get_involved', 'university_intro', 'Get involved: universities and student teams', 300),
  ('get_involved', 'business_intro', 'Get involved: businesses and community partners', 300),
  ('contact', 'intro', 'Contact: intro', 300),
  ('give', 'intro', 'Donate: intro', 400)
ON CONFLICT (page_key, block_key) DO NOTHING;

-- Older demo blocks: make sure the limits fit the page text.
UPDATE content_block SET max_length = 1200 WHERE page_key = 'about' AND block_key = 'history' AND max_length < 1200;
UPDATE content_block SET max_length = 300  WHERE page_key = 'home'  AND block_key = 'mission' AND max_length < 300;

-- Demo published text that differs from the page: align it to the page's
-- approved wording (exact old body only, like 009).
UPDATE content_version AS v SET body = 'To uplift families in the Solomon Islands by bridging the gap between need and opportunity, empowering lives of dignity, faith, and self-reliance.'
  FROM content_block AS c
 WHERE v.block_id = c.block_id AND c.page_key = 'home' AND c.block_key = 'mission' AND v.status = 'published'
   AND v.body = 'We work alongside Solomon Islanders on education, healthcare, small businesses and safe homes.';
UPDATE content_version AS v SET body = 'Your support helps families in the Solomon Islands with school fees and supplies, clean water, safer homes, food assistance, and opportunities to earn a living.'
  FROM content_block AS c
 WHERE v.block_id = c.block_id AND c.page_key = 'give' AND c.block_key = 'intro' AND v.status = 'published'
   AND v.body = 'Every gift goes to a named project. We report what it paid for, with photos, every quarter.';
UPDATE content_version AS v SET body = 'Corey and Janis Lindley have spent decades helping families build lives of dignity and self-reliance. While serving an 18-month mission for The Church of Jesus Christ of Latter-day Saints in the Solomon Islands, they saw needs in education, housing, and livelihoods. With support from Solomon Islanders, they founded Solomon Rise and Care Association in 2025 and continue to fund its work.'
  FROM content_block AS c
 WHERE v.block_id = c.block_id AND c.page_key = 'about' AND c.block_key = 'history' AND v.status = 'published'
   AND v.body IN ('Corey and Janis Lindley founded Solomon Rise and Care Association in 2025 with support from Solomon Islanders. While serving an 18-month mission for The Church of Jesus Christ of Latter-day Saints, they saw needs in education, housing, and livelihoods that the association was established to address.',
                  'Founded in 2025 by Daniel and Ruth Kelly while serving a mission in Honiara.');

-- 2. Columns ----------------------------------------------------------------
ALTER TABLE team_member ADD COLUMN IF NOT EXISTS is_visible BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE team_member ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();
ALTER TABLE organization ADD COLUMN IF NOT EXISTS logo_s3_key VARCHAR(300);
ALTER TABLE governance_document ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- 3. Demo rows that look real --------------------------------------------
-- The founders' names are stated on the About page; the others become
-- clearly marked examples. All stay hidden until staff choose to show them.
UPDATE team_member SET full_name = 'Corey Lindley', title = 'Co-founder',
       bio = 'Co-founded Solomon Rise and Care Association in 2025 after serving an 18-month mission in the Solomon Islands.',
       photo_s3_key = NULL, is_board = false, is_named_contact = false, contact_for_type = NULL, public_email = NULL, is_visible = false
 WHERE full_name = 'Daniel Kelly' AND public_email = 'daniel@srca.org';
UPDATE team_member SET full_name = 'Janis Lindley', title = 'Co-founder',
       bio = 'Co-founded Solomon Rise and Care Association in 2025 after serving an 18-month mission in the Solomon Islands.',
       photo_s3_key = NULL, is_board = false, is_named_contact = false, contact_for_type = NULL, public_email = NULL, is_visible = false
 WHERE full_name = 'Ruth Kelly' AND public_email = 'ruth@srca.org';
UPDATE team_member SET full_name = 'Example board member', title = 'Example title',
       bio = 'Example entry. Replace it with a real person, or delete it.', photo_s3_key = NULL, is_visible = false
 WHERE full_name = 'Emily Hart' AND photo_s3_key = 'team/emily.jpg';
UPDATE team_member SET full_name = 'Example staff member', title = 'Example title',
       bio = 'Example entry. Replace it with a real person, or delete it.', photo_s3_key = NULL,
       is_named_contact = false, contact_for_type = NULL, public_email = NULL, is_visible = false
 WHERE full_name = 'Samuel Riogano' AND public_email = 'samuel@srca.org';
UPDATE organization SET is_public_partner = false
 WHERE (name, website) IN (('Pacific Hope Foundation', 'pacifichope.org'), ('Wasatch University', 'wasatch.edu'));
UPDATE governance_document SET is_public = false
 WHERE s3_key IN ('docs/annual-2025.pdf', 'docs/constitution.pdf', 'docs/trust-cert.pdf', 'docs/minutes-2026q2.pdf')
   AND file_bytes IN (2400000, 380000, 150000, 210000);

-- 4. The app's role on RDS (only where it exists; local databases skip it).
-- DELETE on team_member and governance_document: hidden, unreferenced rows
-- may be removed (lib/public-site.js checks that first).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'srca_app') THEN
    GRANT SELECT ON TABLE content_block TO srca_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE team_member, governance_document TO srca_app;
    GRANT SELECT, INSERT, UPDATE ON TABLE organization TO srca_app;
    GRANT USAGE, SELECT ON SEQUENCE team_member_team_member_id_seq, governance_document_document_id_seq,
      organization_org_id_seq TO srca_app;
  END IF;
END $$;

COMMIT;
