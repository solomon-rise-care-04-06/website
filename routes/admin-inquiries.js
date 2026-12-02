const express = require('express');
const { query } = require('../db/pool');
const requireLogin = require('../middleware/requireLogin');
const { hasPermission } = require('../middleware/permissions');
const { requireSameOrigin } = require('../lib/same-origin');

const router = express.Router();
const canRead = requireLogin('admin', 'editor', 'viewer');
const canRespond = requireLogin('admin', 'editor');
const pageSize = 50;
const labels = {
  donor: 'Giving', funder: 'Funding', university: 'University partnership',
  business: 'Business partnership', volunteer_mentor: 'Volunteer or mentor', other: 'Other',
};
const dateFormat = new Intl.DateTimeFormat('en', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Pacific/Guadalcanal',
});
const displayDate = value => dateFormat.format(new Date(value));
const contactName = contact => [contact.first_name, contact.last_name].filter(Boolean).join(' ') || contact.email;
const notFound = res => res.status(404).render('public/404', { title: 'Inquiry not found' });

function privatePage(req, res, next) {
  const user = req.session.user;
  res.locals.canManageStaff = !user.localPreview && hasPermission(user.role, 'staff:manage');
  res.locals.canReadAudit = !user.localPreview && hasPermission(user.role, 'audit:read');
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'same-origin' });
  next();
}

router.param('inquiryId', (_req, res, next, id) => {
  if (!/^[1-9]\d{0,9}$/.test(id) || Number(id) > 2147483647) return notFound(res);
  next();
});

router.get('/inquiries', canRead, privatePage, async (req, res, next) => {
  try {
    const filter = req.query.status === 'responded' ? 'responded' : 'new';
    const page = Math.min(100000, Math.max(1, parseInt(req.query.page, 10) || 1));
    const { rows } = await query(`
      SELECT i.inquiry_id, i.inquiry_type, i.submitted_at, c.first_name, c.last_name, c.email
      FROM public.inquiry i JOIN public.contact c USING (contact_id)
      WHERE NOT i.is_spam AND (i.first_response_at IS NOT NULL) = $1
      ORDER BY i.submitted_at DESC, i.inquiry_id DESC
      LIMIT $2 OFFSET $3
    `, [filter === 'responded', pageSize + 1, (page - 1) * pageSize]);
    res.render('admin/inquiry-list', {
      title: 'Contact inquiries', navCurrent: 'inquiries', filter, page, labels, displayDate, contactName,
      inquiries: rows.slice(0, pageSize), hasNext: rows.length > pageSize,
    });
  } catch (error) { next(error); }
});

router.get('/inquiries/:inquiryId', canRead, privatePage, async (req, res, next) => {
  try {
    const { rows: [inquiry] } = await query(`
      SELECT i.inquiry_id, i.inquiry_type, i.submitted_at, i.first_response_at,
             i.message, i.giving_range, i.university_program, i.source_page, i.auto_reply_sent_at,
             c.first_name, c.last_name, c.email, c.phone, c.role_title,
             c.country_code, c.state_region, o.name AS organization,
             receipt.status AS receipt_status, receipt.ses_message_id AS receipt_id,
             ARRAY(SELECT p.name FROM public.inquiry_pillar ip JOIN public.pillar p USING (pillar_id)
               WHERE ip.inquiry_id = i.inquiry_id ORDER BY p.sort_order) AS pillars,
             ARRAY(SELECT s.name FROM public.inquiry_support_type ist JOIN public.support_type s USING (support_type_id)
               WHERE ist.inquiry_id = i.inquiry_id ORDER BY s.support_type_id) AS support
      FROM public.inquiry i
      JOIN public.contact c USING (contact_id)
      LEFT JOIN public.organization o USING (org_id)
      LEFT JOIN LATERAL (
        SELECT status, ses_message_id FROM public.email_log
        WHERE inquiry_id = i.inquiry_id AND template = 'auto_reply'
        ORDER BY email_id DESC LIMIT 1
      ) receipt ON true
      WHERE i.inquiry_id = $1 AND NOT i.is_spam
    `, [req.params.inquiryId]);
    if (!inquiry) return notFound(res);
    res.render('admin/inquiry-detail', {
      title: 'Contact inquiry', navCurrent: 'inquiries', inquiry, labels, displayDate, contactName,
      mayRespond: ['admin', 'editor'].includes(req.session.user.role),
    });
  } catch (error) { next(error); }
});

router.post('/inquiries/:inquiryId/responded', canRespond, privatePage, requireSameOrigin, async (req, res, next) => {
  try {
    const result = await query(`
      UPDATE public.inquiry SET first_response_at = coalesce(first_response_at, now())
      WHERE inquiry_id = $1 AND NOT is_spam
    `, [req.params.inquiryId]);
    if (!result.rowCount) return notFound(res);
    res.redirect(303, `/admin/inquiries/${req.params.inquiryId}`);
  } catch (error) { next(error); }
});

module.exports = router;
