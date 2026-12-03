-- 005: drafts, publishing and history for business profiles, page text and
-- stories (lib/versions.js, /admin/content). Owner: Michael.
--
-- Why: staff now edit what the public site shows through drafts. Each item
-- (a business, a page text block, a story) may have at most ONE open draft
-- and at most ONE published version at a time; everything older is history
-- with status 'archived'. Partial unique indexes make the database enforce
-- that, so two staff publishing at the same moment can't leave two "live"
-- versions.
--
-- Before the indexes can be created, any duplicates already in the table
-- are tidied: the newest draft (and the newest published version) of each
-- item is kept and the others are set to 'archived'. Nothing is DELETEd,
-- so no history is lost. Safe to run more than once.
BEGIN;

-- 1. Tidy duplicates (newest wins; ties broken by the higher version_id).
UPDATE business_version v SET status = 'archived'
 WHERE v.status = 'draft' AND EXISTS (
   SELECT 1 FROM business_version n WHERE n.business_id = v.business_id AND n.status = 'draft'
      AND (n.created_at, n.version_id) > (v.created_at, v.version_id));
UPDATE business_version v SET status = 'archived'
 WHERE v.status = 'published' AND EXISTS (
   SELECT 1 FROM business_version n WHERE n.business_id = v.business_id AND n.status = 'published'
      AND (COALESCE(n.published_at, n.created_at), n.version_id) > (COALESCE(v.published_at, v.created_at), v.version_id));

UPDATE content_version v SET status = 'archived'
 WHERE v.status = 'draft' AND EXISTS (
   SELECT 1 FROM content_version n WHERE n.block_id = v.block_id AND n.status = 'draft'
      AND (n.created_at, n.version_id) > (v.created_at, v.version_id));
UPDATE content_version v SET status = 'archived'
 WHERE v.status = 'published' AND EXISTS (
   SELECT 1 FROM content_version n WHERE n.block_id = v.block_id AND n.status = 'published'
      AND (COALESCE(n.published_at, n.created_at), n.version_id) > (COALESCE(v.published_at, v.created_at), v.version_id));

UPDATE story_version v SET status = 'archived'
 WHERE v.status = 'draft' AND EXISTS (
   SELECT 1 FROM story_version n WHERE n.story_id = v.story_id AND n.status = 'draft'
      AND (n.created_at, n.version_id) > (v.created_at, v.version_id));
UPDATE story_version v SET status = 'archived'
 WHERE v.status = 'published' AND EXISTS (
   SELECT 1 FROM story_version n WHERE n.story_id = v.story_id AND n.status = 'published'
      AND (COALESCE(n.published_at, n.created_at), n.version_id) > (COALESCE(v.published_at, v.created_at), v.version_id));

-- 2. One open draft and one published version per item.
CREATE UNIQUE INDEX IF NOT EXISTS business_version_one_draft     ON business_version (business_id) WHERE status = 'draft';
CREATE UNIQUE INDEX IF NOT EXISTS business_version_one_published ON business_version (business_id) WHERE status = 'published';
CREATE UNIQUE INDEX IF NOT EXISTS content_version_one_draft      ON content_version (block_id)     WHERE status = 'draft';
CREATE UNIQUE INDEX IF NOT EXISTS content_version_one_published  ON content_version (block_id)     WHERE status = 'published';
CREATE UNIQUE INDEX IF NOT EXISTS story_version_one_draft        ON story_version (story_id)       WHERE status = 'draft';
CREATE UNIQUE INDEX IF NOT EXISTS story_version_one_published    ON story_version (story_id)       WHERE status = 'published';

-- 3. The app's role on RDS (only where it exists; local databases skip it).
-- No DELETE: drafts are replaced or archived, never removed.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'srca_app') THEN
    GRANT SELECT ON TABLE content_block TO srca_app;
    GRANT SELECT, UPDATE ON TABLE business TO srca_app;
    GRANT SELECT, INSERT, UPDATE ON TABLE business_version, content_version, story_version TO srca_app;
    GRANT USAGE, SELECT ON SEQUENCE business_version_version_id_seq, content_version_version_id_seq,
      story_version_version_id_seq TO srca_app;
  END IF;
END $$;

COMMIT;
