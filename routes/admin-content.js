const express = require('express');
const { pool, query } = require('../db/pool');
const requireLogin = require('../middleware/requireLogin');
const { hasPermission, requirePermission, ROLE_LABELS } = require('../middleware/permissions');
const { csrfToken, requireCsrf } = require('../middleware/csrf');
const { requireSameOrigin } = require('../lib/same-origin');
const impactSnapshot = require('../data/impact-snapshot.json');

const router = express.Router();
const STYLESHEETS = ['/css/tokens.css', '/css/components.css', '/css/fonts.css', '/css/admin-field.css'];

router.use(['/content', '/content/*'], (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  res.set('Referrer-Policy', 'same-origin');
  next();
});

function positiveId(value) {
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function renderLocals(req) {
  const user = req.session.user;
  return {
    title: 'Public website content',
    account: { email: user.email, roleLabel: ROLE_LABELS[user.role] || user.role },
    csrfToken: csrfToken(req),
    canEdit: hasPermission(user.role, 'content:edit'),
    canPublish: hasPermission(user.role, 'content:publish'),
    canManageStaff: hasPermission(user.role, 'staff:manage'),
    canReadAudit: hasPermission(user.role, 'audit:read'),
    canViewDashboard: hasPermission(user.role, 'dashboard:view'),
    canFieldReview: hasPermission(user.role, 'field:read'),
    navCurrent: 'content',
    stylesheets: STYLESHEETS,
  };
}

function redirectWithMessage(res, location, key, value) {
  return res.redirect(`${location}?${key}=${encodeURIComponent(value)}`);
}

async function writeAudit(client, req, action, versionId, details) {
  await client.query(
    `INSERT INTO audit_log (user_id, action, table_name, record_id, details, ip_address)
     VALUES ($1, $2, 'content_version', $3, $4::jsonb, $5::inet)`,
    [req.session.user.user_id, action, String(versionId), JSON.stringify(details), req.ip]
  );
}

async function withTransaction(work) {
  if (!pool) throw new Error('Database is not configured.');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function createDraft(req, blockId, body, sourceVersionId = null) {
  return withTransaction(async (client) => {
    const blockResult = await client.query(
      'SELECT block_id, max_length FROM content_block WHERE block_id = $1 FOR UPDATE',
      [blockId]
    );
    const block = blockResult.rows[0];
    if (!block) return { error: 'missing' };

    let draftBody = body;
    if (sourceVersionId !== null) {
      const sourceResult = await client.query(
        'SELECT body FROM content_version WHERE version_id = $1 AND block_id = $2',
        [sourceVersionId, blockId]
      );
      if (!sourceResult.rowCount) return { error: 'missing-version' };
      draftBody = sourceResult.rows[0].body;
    }

    if (typeof draftBody !== 'string' || (block.max_length && [...draftBody].length > block.max_length)) {
      return { error: 'too-long' };
    }

    const inserted = await client.query(
      `INSERT INTO content_version (block_id, body, status, created_by)
       VALUES ($1, $2, 'draft', $3)
       RETURNING version_id`,
      [blockId, draftBody, req.session.user.user_id]
    );
    const versionId = inserted.rows[0].version_id;
    await writeAudit(client, req, sourceVersionId === null ? 'content_draft' : 'content_restore', versionId, {
      block_id: blockId,
      source_version_id: sourceVersionId,
    });
    return { versionId };
  });
}

router.get('/content', requireLogin(), requirePermission('content:read'), async (req, res) => {
  try {
    const { rows } = await query(
      `SELECT block.block_id, block.page_key, block.block_key, block.label, block.max_length,
              published.version_id AS published_version_id, published.body AS published_body,
              published.created_at AS published_at,
              draft.version_id AS draft_version_id, draft.body AS draft_body, draft.created_at AS draft_at,
              (SELECT count(*)::int FROM content_version history WHERE history.block_id = block.block_id) AS version_count
         FROM content_block block
         LEFT JOIN LATERAL (
           SELECT version_id, body, created_at FROM content_version
            WHERE block_id = block.block_id AND status = 'published'
            ORDER BY published_at DESC NULLS LAST, version_id DESC LIMIT 1
         ) published ON true
         LEFT JOIN LATERAL (
           SELECT version_id, body, created_at FROM content_version
            WHERE block_id = block.block_id AND status = 'draft'
            ORDER BY created_at DESC, version_id DESC LIMIT 1
         ) draft ON true
        ORDER BY block.page_key, block.block_id`
    );
    const notice = {
      draft: 'Draft saved. It is not visible on the public website.',
      published: 'The selected version is now live on the public website.',
      restored: 'Earlier version copied into a new draft.',
    }[req.query.notice] || '';
    res.render('admin/content', {
      ...renderLocals(req), blocks: rows, notice,
      error: req.query.error === 'too-long' ? 'Text exceeds the character limit for this block.' : '',
    });
  } catch (error) {
    console.error('Could not load public content editor:', error.code || error.name);
    res.status(503).send('The content editor is temporarily unavailable.');
  }
});

router.get('/content/:blockId/history', requireLogin(), requirePermission('content:read'), async (req, res) => {
  const blockId = positiveId(req.params.blockId);
  if (!blockId) return res.sendStatus(404);
  try {
    const blockResult = await query(
      'SELECT block_id, page_key, block_key, label FROM content_block WHERE block_id = $1',
      [blockId]
    );
    if (!blockResult.rowCount) return res.sendStatus(404);
    const { rows } = await query(
      `SELECT version.version_id, version.body, version.status, version.created_at,
              version.published_at, creator.full_name AS created_by_name,
              publisher.full_name AS published_by_name
         FROM content_version version
         JOIN app_user creator ON creator.user_id = version.created_by
         LEFT JOIN app_user publisher ON publisher.user_id = version.published_by
        WHERE version.block_id = $1
        ORDER BY version.version_id DESC`,
      [blockId]
    );
    res.render('admin/content-history', {
      ...renderLocals(req), block: blockResult.rows[0], versions: rows,
      notice: req.query.notice === 'restored' ? 'Earlier version copied into a new draft.' : '',
    });
  } catch (error) {
    console.error('Could not load content history:', error.code || error.name);
    res.status(503).send('Version history is temporarily unavailable.');
  }
});

router.get('/content/:blockId/preview/:versionId', requireLogin(), requirePermission('content:read'), async (req, res) => {
  const blockId = positiveId(req.params.blockId);
  const versionId = positiveId(req.params.versionId);
  if (!blockId || !versionId) return res.sendStatus(404);
  try {
    const result = await query(
      `SELECT block.page_key, block.block_key, version.body
         FROM content_block block
         JOIN content_version version ON version.block_id = block.block_id
        WHERE block.block_id = $1 AND version.version_id = $2`,
      [blockId, versionId]
    );
    if (!result.rowCount) return res.sendStatus(404);
    const { page_key: pageKey, block_key: blockKey, body } = result.rows[0];
    const page = {
      home: { title: 'Home', contentView: 'home' },
      about: { title: 'About', contentView: 'about' },
      contact: { title: 'Contact', contentView: 'contact' },
    }[pageKey];
    if (!page) return res.status(400).send('Preview is not configured for this page.');
    const published = await query(
      `SELECT block.block_key, version.body
         FROM content_block block
         JOIN LATERAL (
           SELECT body FROM content_version
            WHERE block_id = block.block_id AND status = 'published'
            ORDER BY published_at DESC NULLS LAST, version_id DESC LIMIT 1
         ) version ON true
        WHERE block.page_key = $1`,
      [pageKey]
    );
    const publicContent = Object.fromEntries(published.rows.map(row => [row.block_key, row.body]));
    publicContent[blockKey] = body;

    const dateString = impactSnapshot.asOf.length === 7 ? `${impactSnapshot.asOf}-01` : impactSnapshot.asOf;
    const snapshotLabel = new Intl.DateTimeFormat('en-US', {
      month: 'long', year: 'numeric', day: impactSnapshot.asOf.length === 7 ? undefined : 'numeric', timeZone: 'UTC',
    }).format(new Date(dateString));
    const impactResults = impactSnapshot.measures.map(({ label, value, atLeast, headline }) => ({
      label, displayValue: new Intl.NumberFormat('en-US').format(value), atLeast, headline,
    }));
    res.set('Cache-Control', 'no-store').render('public/site-page', {
      ...page,
      publicContent,
      previewMode: true,
      impactResults: impactResults.filter(({ headline }) => headline),
      snapshotDate: impactSnapshot.asOf,
      snapshotLabel,
      inquiryType: '',
      inquiryTypes: {
        donor: 'Giving', funder: 'Funding', university: 'University partnership',
        business: 'Business partnership', volunteer: 'Volunteering', other: 'Other',
      },
    });
  } catch (error) {
    console.error('Could not preview content version:', error.code || error.name);
    res.status(503).send('The content preview is temporarily unavailable.');
  }
});

router.post('/content/:blockId/drafts', requireLogin(), requirePermission('content:edit'), requireSameOrigin, requireCsrf, async (req, res) => {
  const blockId = positiveId(req.params.blockId);
  if (!blockId) return res.sendStatus(404);
  try {
    const result = await createDraft(req, blockId, req.body.body);
    if (result.error === 'missing') return res.sendStatus(404);
    if (result.error === 'too-long') return redirectWithMessage(res, '/admin/content', 'error', 'too-long');
    return redirectWithMessage(res, '/admin/content', 'notice', 'draft');
  } catch (error) {
    console.error('Could not save content draft:', error.code || error.name);
    return res.status(503).send('The draft could not be saved. Please try again.');
  }
});

router.post('/content/:blockId/versions/:versionId/restore', requireLogin(), requirePermission('content:edit'), requireSameOrigin, requireCsrf, async (req, res) => {
  const blockId = positiveId(req.params.blockId);
  const versionId = positiveId(req.params.versionId);
  if (!blockId || !versionId) return res.sendStatus(404);
  try {
    const result = await createDraft(req, blockId, '', versionId);
    if (result.error === 'missing' || result.error === 'missing-version') return res.sendStatus(404);
    if (result.error === 'too-long') return redirectWithMessage(res, `/admin/content/${blockId}/history`, 'error', 'too-long');
    return redirectWithMessage(res, `/admin/content/${blockId}/history`, 'notice', 'restored');
  } catch (error) {
    console.error('Could not restore content version:', error.code || error.name);
    return res.status(503).send('The earlier version could not be copied into a draft.');
  }
});

router.post('/content/:blockId/versions/:versionId/publish', requireLogin(), requirePermission('content:publish'), requireSameOrigin, requireCsrf, async (req, res) => {
  const blockId = positiveId(req.params.blockId);
  const versionId = positiveId(req.params.versionId);
  if (!blockId || !versionId) return res.sendStatus(404);
  try {
    const published = await withTransaction(async (client) => {
      const target = await client.query(
        `SELECT version_id FROM content_version
          WHERE version_id = $1 AND block_id = $2 AND status = 'draft'
          FOR UPDATE`,
        [versionId, blockId]
      );
      if (!target.rowCount) return false;
      await client.query(
        `UPDATE content_version SET status = 'archived'
          WHERE block_id = $1 AND status = 'published'`,
        [blockId]
      );
      await client.query(
        `UPDATE content_version SET status = 'published', published_by = $1, published_at = now()
          WHERE version_id = $2 AND block_id = $3 AND status = 'draft'`,
        [req.session.user.user_id, versionId, blockId]
      );
      await writeAudit(client, req, 'content_publish', versionId, { block_id: blockId });
      return true;
    });
    if (!published) return res.sendStatus(409);
    return redirectWithMessage(res, '/admin/content', 'notice', 'published');
  } catch (error) {
    console.error('Could not publish content version:', error.code || error.name);
    return res.status(503).send('The version could not be published. Please try again.');
  }
});

module.exports = router;
