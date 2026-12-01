// Admin site for SRCA staff. Owner: Heidi (backup: Frankie).
// Roles: admin, editor, viewer. MFA uses authenticator-app codes, not SMS.
const express = require('express');
const requireLogin = require('../middleware/requireLogin');

const router = express.Router();

router.get('/login', (req, res) => res.render('admin/login', { title: 'Staff login', next: req.query.next || '/admin' }));

router.post('/login', (req, res) => {
  // TODO: look up app_user, bcrypt.compare the password, then require a TOTP
  // code (otplib) before setting req.session.user = { id, role, mfaPassed: true }.
  res.status(501).send('Login not built yet.');
});

router.post('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/'));
});

// Everything below this line needs a logged-in staff member.
router.use(requireLogin());

router.get('/', (req, res) => res.render('admin/dashboard', { title: 'Dashboard', user: req.session.user }));

// TODO: CRM (inquiries, contacts, notes, owners, statuses, 5-day flag),
// field-entry review queue, content drafts + publishing, consent records,
// chatbot metrics page, audit log, CSV export (admins only):
// router.get('/crm/export.csv', requireLogin('admin'), ...)

module.exports = router;
