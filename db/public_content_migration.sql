-- Align the original demo publications with the current public site copy.
-- Exact old-body checks make this safe to repeat and preserve any staff-edited text.
BEGIN;

UPDATE content_version AS version
   SET body = 'Our Mission'
  FROM content_block AS block
 WHERE version.block_id = block.block_id
   AND block.page_key = 'home' AND block.block_key = 'hero_title'
   AND version.status = 'published'
   AND version.body = 'Rising together in the Solomon Islands';

UPDATE content_version AS version
   SET body = 'Corey and Janis Lindley founded Solomon Rise and Care Association in 2025 with support from Solomon Islanders. While serving an 18-month mission for The Church of Jesus Christ of Latter-day Saints, they saw needs in education, housing, and livelihoods that the association was established to address.'
  FROM content_block AS block
 WHERE version.block_id = block.block_id
   AND block.page_key = 'about' AND block.block_key = 'history'
   AND version.status = 'published'
   AND version.body = 'Founded in 2025 by Daniel and Ruth Kelly while serving a mission in Honiara.';

UPDATE content_version AS version
   SET body = 'Get in touch with the Honiara team to ask about giving, propose a partnership, or learn more about our work.'
  FROM content_block AS block
 WHERE version.block_id = block.block_id
   AND block.page_key = 'contact' AND block.block_key = 'intro'
   AND version.status = 'published'
   AND version.body = 'Questions? Reach a named person below.';

COMMIT;
