// Public site for donors, funders, partners and universities.
// Owned by the whole team; keep every page under the 1 MB first-load budget.
const express = require('express');
const rateLimit = require('express-rate-limit');

const router = express.Router();

// Spam protection on the inquiry form: at most 5 submissions per IP per hour.
const inquiryLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 5 });

router.get('/', (req, res) => res.render('public/home', { title: 'Solomon Rise & Care' }));

// TODO: about, our-work/:pillar, impact-map, businesses, accountability,
// get-involved/:path, projects (university board), contact

router.get('/contact', (req, res) => {
  // ?type=donor etc. pre-fills the inquiry type from the Get Involved paths.
  res.render('public/contact', { title: 'Contact us', inquiryType: req.query.type || '' });
});

router.post('/inquiries', inquiryLimiter, (req, res) => {
  // TODO: validate fields, honeypot check, save to Postgres, match repeat
  // submitters by email, AI triage, SES auto-reply + owner alert.
  res.status(501).send('Inquiry form not built yet.');
});

module.exports = router;
