// Page text on the public site, from Site content (lib/versions.js). Owner: Michael.
//
// The donor-site pages (Ash's HTML) mark each editable piece of text like this:
//   <span data-block="home.mission">built-in text</span>
// renderBlocks() swaps each region for the PUBLISHED content_version of that
// block, HTML-escaped, or keeps the built-in text when nothing is published.
// Either way the <span> wrapper is removed, so the page's markup (and so its
// styling) is exactly what Ash wrote; only the words change.
//
// Plain text only: staff text is always escaped, never trusted as HTML, and
// line breaks become spaces (each region sits inside one heading or <p>).
//
// Published blocks are read in one query and kept for 60 seconds, so a page
// view costs no database call most of the time. lib/versions.js calls
// clearBlockCache() after every publish, so a change shows at once in this
// process; anything else (another instance) catches up within 60 seconds.
const { query } = require('../db/pool');

const TTL_MS = 60 * 1000;
const REGION = /<span data-block="([a-z0-9_]+)\.([a-z0-9_]+)">([\s\S]*?)<\/span>/g;

let cache = null; // { at, blocks: Map('page.block' -> body) }
let loading = null;

const escapeHtml = (value) => String(value)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

async function loadPublished(now = Date.now()) {
  if (cache && now - cache.at < TTL_MS) return cache.blocks;
  // One query in flight at a time, however many pages render at once.
  loading ??= query(`
    SELECT c.page_key, c.block_key, v.body FROM content_block c
      JOIN content_version v ON v.block_id = c.block_id AND v.status = 'published'`)
    .then(({ rows }) => {
      const blocks = new Map(rows.map((r) => [`${r.page_key}.${r.block_key}`, r.body]));
      cache = { at: Date.now(), blocks };
      return blocks;
    })
    .finally(() => { loading = null; });
  return loading;
}

function clearBlockCache() {
  cache = null;
}

// html -> html with every region filled. If the database can't be reached,
// the page still renders with its built-in text.
async function renderBlocks(html) {
  if (!html.includes('data-block="')) return html;
  let blocks = new Map();
  try {
    blocks = await loadPublished();
  } catch (error) {
    console.error('Page text query failed:', error.code || error.name);
  }
  return html.replace(REGION, (_m, page, block, builtIn) => {
    const body = blocks.get(`${page}.${block}`);
    return body == null ? builtIn : escapeHtml(String(body).replace(/\s*\n\s*/g, ' ').trim());
  });
}

module.exports = { renderBlocks, clearBlockCache, loadPublished, escapeHtml, REGION, TTL_MS };
