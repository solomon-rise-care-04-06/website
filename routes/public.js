// Public site for donors, funders, partners and universities.
// Owned by the whole team; keep every page under the 1 MB first-load budget.
const express = require('express');
const rateLimit = require('express-rate-limit');
const impactSnapshot = require('../data/impact-snapshot.json');

const router = express.Router();

// Spam protection on the inquiry form: at most 5 submissions per IP per hour.
const inquiryLimiter = rateLimit({ windowMs: 60 * 60 * 1000, limit: 5 });

// Interim reporting data for the public pages until approved field entries are available.
const monthlySnapshot = impactSnapshot.asOf.length === 7;
const dateString = monthlySnapshot ? `${impactSnapshot.asOf}-01` : impactSnapshot.asOf;
const snapshotLabel = new Intl.DateTimeFormat('en-US', {
  month: 'long',
  year: 'numeric',
  day: monthlySnapshot ? undefined : 'numeric',
  timeZone: 'UTC',
}).format(new Date(dateString));
const numberFormat = new Intl.NumberFormat('en-US');
const results = impactSnapshot.measures.map(({ label, value, atLeast, headline }) => ({
  label,
  displayValue: `${numberFormat.format(value)}${atLeast ? '+' : ''}`,
  headline,
}));
const snapshotDetails = { snapshotDate: impactSnapshot.asOf, snapshotLabel };

function publicPage(title, contentView, options = {}) {
  return (_req, res) => res.render('public/site-page', { title, contentView, ...options });
}

router.get('/', (_req, res) => res.render('public/greeting'));
router.get('/home', publicPage('Home', 'home', {
  ...snapshotDetails,
  impactResults: results.filter(({ headline }) => headline),
}));
router.get('/about', publicPage('About', 'about'));
router.get('/our-work', publicPage('Our Work', 'our-work', {
  ...snapshotDetails,
  impactResults: results,
}));
router.get('/accountability', publicPage('Accountability', 'accountability'));

router.get('/contact', (req, res) => {
  // ?type=donor etc. pre-fills the inquiry type from the Get Involved paths.
  res.render('public/site-page', { title: 'Contact', contentView: 'contact', inquiryType: req.query.type || '' });
});

router.post('/inquiries', inquiryLimiter, (req, res) => {
  // TODO: validate fields, honeypot check, save to Postgres, match repeat
  // submitters by email, AI triage, SES auto-reply + owner alert.
  res.status(501).send('Inquiry form not built yet.');
});

module.exports = router;
