// /admin/okrs: the Goals page. Owner: Michael.
// The numbers and their definitions are in lib/okr.js and the v_okr_* views
// (db/migrations/007_okr_views.sql); this file checks access and renders.
//
// Access: dashboard:view, which all three staff roles have. The page is
// read-only (no forms, no POST routes), so a viewer can see it too.
// requireLogin sends anyone not signed in (or without MFA) to /admin/login.
const express = require('express');
const requireLogin = require('../middleware/requireLogin');
const { hasPermission, requirePermission, ROLE_LABELS } = require('../middleware/permissions');
const { csrfToken } = require('../middleware/csrf');
const okr = require('../lib/okr');

const router = express.Router();
const canRead = [requireLogin('admin', 'editor', 'viewer'), requirePermission('dashboard:view')];

// Dates in Honiara time, where the work happens (same as the review pages).
const dayFmt = new Intl.DateTimeFormat('en-AU', { timeZone: 'Pacific/Guadalcanal', day: 'numeric', month: 'short', year: 'numeric' });
const showDay = (d) => (d ? dayFmt.format(new Date(d)) : '');

router.get('/okrs', ...canRead, async (req, res, next) => {
  try {
    const user = req.session.user;
    // The no-database local preview has nothing to count; say so instead of
    // showing an error.
    const goals = user.localPreview ? null : await okr.getGoalsPage();
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'same-origin' });
    res.render('admin/okrs', {
      title: 'Goals',
      navCurrent: 'okrs',
      extraStylesheets: ['/css/admin-goals.css?v=11'],
      canManageStaff: !user.localPreview && hasPermission(user.role, 'staff:manage'),
      canReadAudit: !user.localPreview && hasPermission(user.role, 'audit:read'),
      csrfToken: csrfToken(req),
      account: { email: user.email, roleLabel: ROLE_LABELS[user.role] || user.role || 'Staff' },
      goals,
      targets: okr.OKR_TARGETS,
      describeKr: okr.describeKr,
      showDay,
    });
  } catch (error) { next(error); }
});

module.exports = router;
