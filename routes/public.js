// Public site for donors, funders, partners and universities.
// Owned by the whole team; keep every page under the 1 MB first-load budget.
const express = require('express');
const rateLimit = require('express-rate-limit');
const impactSnapshot = require('../data/impact-snapshot.json');

const router = express.Router();
const pillarPages = {
  education: 'Education',
  'basic-needs': 'Basic needs',
  'job-creation': 'Job creation',
};
const inquiryTypes = {
  donor: 'Giving',
  funder: 'Funding',
  university: 'University partnership',
  business: 'Business partnership',
  volunteer: 'Volunteering',
  other: 'Other',
};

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
const results = impactSnapshot.measures.map(({ label, value, atLeast, headline, pillar }) => ({
  label,
  displayValue: numberFormat.format(value),
  atLeast,
  headline,
  pillar,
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
router.get('/our-work', publicPage('Our Work', 'our-work'));
for (const [pillar, title] of Object.entries(pillarPages)) {
  router.get(`/our-work/${pillar}`, publicPage(title, `our-work/${pillar}`, {
    ...snapshotDetails,
    impactResults: results.filter(result => result.pillar === pillar),
  }));
}
router.get('/our-work/businesses', (_req, res) => res.redirect('/our-work#businesses'));
router.get('/our-work/impact-map', publicPage('Impact Map', 'our-work/impact-map'));
router.get('/accountability', publicPage('Accountability', 'accountability'));

router.get('/contact', (req, res) => {
  // ?type=donor etc. pre-fills the inquiry type from the Get Involved paths.
  res.render('public/site-page', {
    title: 'Contact',
    contentView: 'contact',
    inquiryType: req.query.type || '',
    inquiryTypes,
  });
});

router.post('/inquiries', inquiryLimiter, (req, res) => {
  // TODO: validate fields, honeypot check, save to Postgres, match repeat
  // submitters by email, AI triage, SES auto-reply + owner alert.
  res.status(501).send('Inquiry form not built yet.');
});

module.exports = router;
