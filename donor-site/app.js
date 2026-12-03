import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import {
  loadImpactMeasures, loadMapLocations, loadFundingAllocations, loadBusinessProfiles, loadProjectReportDetails,
} from './db/public-impact.js';
import { escapeHtml, renderImpactMap } from './impact-map.js';
import { renderContact, validateInquiry } from './inquiry-form.js';
import { renderExampleFundingAllocations, renderFundingAllocations } from './funding-allocations.js';
import { renderBusinessProfile } from './business-profiles.js';
import { inquiriesAvailable, saveInquiry, sendInquiryEmails } from './db/inquiries.js';

export const router = express.Router();
// Newsletter issues for /news (Michael's lib/newsletter.js, CommonJS, on the
// main app's database pool). Loaded on first use.
const requireCjs = createRequire(import.meta.url);
let newsletterModule;
const newsletter = () => (newsletterModule ??= requireCjs('../lib/newsletter.js'));
// Newsletter email subscribers (Frankie's lib/subscribers.js, CommonJS).
let subscribersModule;
const subscribers = () => (subscribersModule ??= requireCjs('../lib/subscribers.js'));
// Page text, team, partners and documents staff edit in the admin (Michael's
// lib/public-site.js, CommonJS). Fills each <span data-block> and
// <!-- list:... --> region; with nothing published the page is unchanged.
let publicSiteModule;
const publicSite = () => (publicSiteModule ??= requireCjs('../lib/public-site.js'));
const fundingMode = process.env.ACCOUNTABILITY_ALLOCATIONS;
const donationCheckout = readDonationCheckout(process.env.DONATION_CHECKOUT_URL);
const publicDirectory = fileURLToPath(new URL('./public/', import.meta.url));
const pagesDirectory = new URL('./pages/', import.meta.url);
const layoutFile = new URL('layout.html', pagesDirectory);
const inquiryFile = new URL('contact-inquiry.html', pagesDirectory);
const leafletDirectory = join(dirname(fileURLToPath(import.meta.resolve('leaflet/package.json'))), 'dist');
const dayFormat = new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const numberFormat = new Intl.NumberFormat('en-US');
const pillarPages = {
  education: 'Education',
  'basic-needs': 'Basic needs',
  'job-creation': 'Job creation',
};
function readDonationCheckout(configuredUrl) {
  if (!configuredUrl?.trim()) return null;
  try {
    const url = new URL(configuredUrl);
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href;
  } catch {
    // A malformed checkout URL should leave the giving inquiry available.
  }
  return null;
}

function renderImpactDate(date) {
  return `<time datetime="${date}">${dayFormat.format(new Date(date))}</time>`;
}

function renderMetrics(metrics) {
  if (!metrics.length) return '';
  const rows = metrics.map(({ label, value }) =>
    `<div><dt>${escapeHtml(label)}</dt><dd>${numberFormat.format(value)}</dd></div>`
  ).join('\n');
  return `<dl class="pillar-metrics">${rows}</dl>`;
}

function renderPillarImpact(content, scope, { reported, fieldReports, unavailable }) {
  const status = unavailable ? '<p>Field report figures are temporarily unavailable.</p>' : '';
  if (scope !== 'basic-needs') {
    return content.replace('{{impact}}', () => renderMetrics([...reported, ...fieldReports]) + status);
  }
  const featured = keys =>
    renderMetrics(keys.map(key => reported.find(measure => measure.key === key)).filter(Boolean));
  const reportMetrics = renderMetrics(fieldReports);
  const reportSection = reportMetrics || unavailable
    ? `<section class="content-section" aria-labelledby="field-results-title">
        <h2 class="srca-heading--hunter" id="field-results-title">Field report results</h2>
        ${unavailable ? status : '<p>These figures come from approved field reports.</p>' + reportMetrics}
      </section>`
    : '';
  return content
    .replace('{{waterImpact}}', () => featured(['wash_stations_built', 'water_people_served']))
    .replace('{{foodImpact}}', () => featured(['food_support_recipients']))
    .replace('{{impactFieldReports}}', () => reportSection);
}

async function getImpactMap() {
  try {
    return await loadMapLocations();
  } catch (error) {
    console.error('Impact map query failed:', error.code || error.name);
    return { locations: [], asOf: null, unavailable: true };
  }
}

// Browser tab titles. The home page carries the full name and what SRCA is,
// which is also what search results and shared links show; other pages lead
// with their own name so open tabs stay easy to tell apart.
const SITE_NAME = 'Solomon Rise &amp; Care Association';
const HOME_TITLE = `${SITE_NAME} | Solomon Islands non-profit`;
const pageTitle = title => (title === 'Home' ? HOME_TITLE : `${escapeHtml(title)} | ${SITE_NAME}`);

// The signup box on /news. The same thank-you shows whether the email was
// new or already on the list, so nobody can use it to check who's signed up.
function renderSignup({ subscribed = false, error = null, email = '', firstName = '' } = {}) {
  const status = subscribed
    ? '<p class="srca-notice" role="status">Thanks! You’re signed up. The next update will arrive by email.</p>'
    : error ? `<p class="srca-notice srca-notice--error" role="alert">${escapeHtml(error)}</p>` : '';
  return `<section class="content-section news-signup" id="newsletter-signup" aria-labelledby="newsletter-signup-title">
  <h2 class="srca-h3 srca-heading--sage-large" id="newsletter-signup-title">Get updates by email</h2>
  <p>About twice a month: what SR&amp;C’s field teams reported, with figures from approved field entries. Unsubscribe any time with one click.</p>
  ${status}
  <form method="post" action="/news/subscribe" class="srca-form news-signup-form">
    <div class="srca-field">
      <label class="srca-label" for="signupEmail">Email</label>
      <input class="srca-control" type="email" id="signupEmail" name="email" autocomplete="email" maxlength="254" required value="${escapeHtml(email)}">
    </div>
    <div class="srca-field">
      <label class="srca-label" for="signupName">First name (optional)</label>
      <input class="srca-control" id="signupName" name="first_name" autocomplete="given-name" maxlength="60" value="${escapeHtml(firstName)}">
    </div>
    <div hidden><label for="signupWebsite">Leave this blank</label><input id="signupWebsite" name="website" tabindex="-1" autocomplete="off"></div>
    <label><input type="checkbox" name="consent" value="yes" required> I agree to receive Solomon Rise and Care updates by email. See our <a href="/accountability#data-privacy">privacy notice</a>.</label>
    <button type="submit" class="srca-button">Sign up</button>
  </form>
</section>`;
}

// A plain page in the site layout (unsubscribe pages).
async function sendLayoutPage(request, response, title, content) {
  const layout = await readFile(layoutFile, 'utf8');
  response.send(layout
    .replace('{{pageClass}}', () => '')
    .replace('{{title}}', () => pageTitle(title))
    .replace('{{staffLogin}}', () => request.app.locals.showDonorStaffLogin ? '<a href="/admin/login">Staff login</a>' : '')
    .replace('{{content}}', () => content));
}

function publicPage(title, file, { impact, map = false, inquiry = false, accountability = false, news = false, giving = false } = {}) {
  const contentFile = new URL(file, pagesDirectory);

  return async (request, response) => {
    const [layout, content] = await Promise.all([
      readFile(layoutFile, 'utf8'),
      readFile(contentFile, 'utf8'),
    ]);

    let body = content;
    if (map || impact) response.set('Cache-Control', 'no-store');
    if (impact) {
      const figures = await loadImpactMeasures(impact);
      body = renderPillarImpact(body, impact, figures);
    }
    if (map) {
      const impactMap = await getImpactMap();
      const hasBusinesses = impactMap.locations.some(location => location.category === 'businesses');
      const hasProjects = impactMap.locations.some(location => location.category !== 'businesses');
      const [businessProfiles, projectReports] = await Promise.all([
        hasBusinesses ? loadBusinessProfiles({ includeNonOperating: true }).catch(error => {
          console.error('Impact map business details query failed:', error.code || error.name);
          return [];
        }) : [],
        hasProjects ? loadProjectReportDetails().catch(error => {
          console.error('Impact map project reports query failed:', error.code || error.name);
          return [];
        }) : [],
      ]);
      const businesses = new Map(businessProfiles.map(profile =>
        [profile.id, renderBusinessProfile(profile, renderImpactDate)]));
      const reports = new Map(projectReports.map(report => [report.id, report]));
      body = body.replace('{{impactMap}}', () => renderImpactMap(impactMap, renderImpactDate, { businesses, reports }));
    }
    if (accountability) {
      let chart = '';
      if (fundingMode === 'preview' || fundingMode === 'published') {
        response.set('Cache-Control', 'no-store');
        try {
          chart = renderFundingAllocations(await loadFundingAllocations(), fundingMode === 'preview');
        } catch (error) {
          console.error('Funding allocation query failed:', error.code || error.name);
        }
      }
      body = body.replace('{{fundingAllocations}}', () => chart || renderExampleFundingAllocations());
    }
    if (news) {
      // Newsletter issues (Michael's lib/newsletter.js, from v_public_newsletters).
      response.set('Cache-Control', 'no-store');
      let issues;
      try {
        issues = newsletter().renderNewsList(await newsletter().listPublished());
      } catch (error) {
        console.error('Newsletter list query failed:', error.code || error.name);
        issues = '<p>Newsletter issues are temporarily unavailable.</p>';
      }
      body = body
        .replace('{{newsIssues}}', () => issues)
        .replace('{{newsletterSignup}}', () => renderSignup({
          ...response.locals.signup,
          subscribed: request.method === 'GET' && request.query.subscribed === '1',
        }));
    }
    if (giving) {
      body = body
        .replace('{{donationCheckout}}', () => donationCheckout
          ? `<a class="srca-button" href="${escapeHtml(donationCheckout)}" rel="noreferrer">Continue to donation checkout</a>`
          : '')
        .replace('{{givingInquiryStyle}}', donationCheckout ? ' srca-button--secondary' : '');
    }
    if (inquiry) {
      response.set('Cache-Control', 'no-store');
      const inquiryType = request.query.type;
      const sent = request.method === 'GET' && request.query.sent === '1';
      let inquirySection = '';
      if (['donor', 'university', 'business'].includes(inquiryType) || sent || request.method === 'POST') {
        inquirySection = renderContact(await readFile(inquiryFile, 'utf8'), {
          available: inquiriesAvailable,
          sent,
          values: { inquiryType },
          ...response.locals.inquiry,
        });
      }
      body = body.replace('{{contactInquiry}}', () => inquirySection);
    }
    body = await publicSite().renderPage(body);
    response.send(layout
      .replace('{{pageClass}}', () => file === 'home.html' ? ' home-page' : '')
      .replace('{{title}}', () => pageTitle(title))
      .replace('{{staffLogin}}', () => request.app.locals.showDonorStaffLogin
        ? '<a href="/admin/login">Staff login</a>'
        : '')
      .replace('{{content}}', () => body));
  };
}

router.use('/assets/leaflet', express.static(leafletDirectory, { immutable: true, maxAge: '30d' }));
router.use('/donor-assets', express.static(publicDirectory));
router.get('/', (_req, res) => res.sendFile(join(publicDirectory, 'index.html')));
router.get('/home', publicPage('Home', 'home.html', { impact: 'headline' }));
router.get('/about', publicPage('About', 'about.html'));
router.get('/give', publicPage('Donate', 'give.html', { giving: true }));
const newsPage = publicPage('News', 'news.html', { news: true });
router.get('/news', newsPage);

// Newsletter signup (the box on /news and the footer form). Same protections
// as the inquiry form: rate limit, no cross-site posts, a honeypot field, and
// a required consent tick. Always the same thank-you, new or not.
const signupLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  handler: (_request, response) => response.status(429).send('Please wait an hour before trying to sign up again.'),
});
router.post('/news/subscribe', signupLimiter, express.urlencoded({ extended: false, limit: '4kb', parameterLimit: 10 }),
  async (request, response) => {
    if (request.get('Sec-Fetch-Site') === 'cross-site') {
      return response.status(403).send('Open the News page directly to sign up.');
    }
    const thanks = () => response.redirect(303, '/news?subscribed=1#newsletter-signup');
    if (request.body?.website) return thanks();
    const email = String(request.body?.email || '').slice(0, 254);
    const firstName = String(request.body?.first_name || '').slice(0, 60);
    const retry = (status, error) => {
      response.locals.signup = { error, email, firstName };
      return newsPage(request, response.status(status));
    };
    if (request.body?.consent !== 'yes') return retry(422, 'Tick the box to agree to receive updates by email.');
    let out;
    try {
      out = await subscribers().subscribe({ email, firstName, source: 'signup' });
    } catch (error) {
      console.error('Newsletter signup failed:', error.code || error.name);
      return retry(503, 'Sign-up is temporarily unavailable. Please try again later.');
    }
    if (out.result === 'invalid') return retry(422, out.error);
    return thanks();
  });

// Unsubscribe, from the link in every newsletter email. GET only shows a
// confirm button (mail scanners that follow links mustn't unsubscribe
// anyone); POST does it. Email apps' one-click unsubscribe (RFC 8058,
// the List-Unsubscribe-Post header) POSTs here too, so no form token is
// needed: the unguessable token in the link is the permission.
const unsubscribeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  handler: (_request, response) => response.status(429).send('Please wait a few minutes and try again.'),
});
const unsubscribeHead = '<header class="news-intro"><h1 class="srca-h2 srca-heading--hunter">Newsletter email</h1></header>';
const invalidLink = `${unsubscribeHead}<section class="content-section"><p>This unsubscribe link isn’t valid. If you keep getting emails you didn’t ask for, write to <a href="mailto:staff@solomonrisecare.com">staff@solomonrisecare.com</a>.</p></section>`;
router.get('/news/unsubscribe/:token', unsubscribeLimiter, async (request, response) => {
  response.set('Cache-Control', 'no-store');
  let contact;
  try {
    contact = await subscribers().findByToken(request.params.token);
  } catch (error) {
    console.error('Unsubscribe lookup failed:', error.code || error.name);
    return response.status(503).send('Unsubscribing is temporarily unavailable. Please try again later.');
  }
  if (!contact) return sendLayoutPage(request, response.status(404), 'Unsubscribe', invalidLink);
  if (contact.unsubscribed_at) {
    return sendLayoutPage(request, response, 'Unsubscribe', `${unsubscribeHead}<section class="content-section"><p>${escapeHtml(contact.email)} is already unsubscribed. You won’t get any more newsletter emails.</p></section>`);
  }
  return sendLayoutPage(request, response, 'Unsubscribe', `${unsubscribeHead}
<section class="content-section">
  <p>Stop sending Solomon Rise and Care newsletter emails to <strong>${escapeHtml(contact.email)}</strong>?</p>
  <form method="post" action="/news/unsubscribe/${escapeHtml(request.params.token)}">
    <button type="submit" class="srca-button">Unsubscribe</button>
  </form>
  <p>You can still read every update on our <a href="/news">News page</a>.</p>
</section>`);
});
router.post('/news/unsubscribe/:token', unsubscribeLimiter, express.urlencoded({ extended: false, limit: '1kb', parameterLimit: 5 }),
  async (request, response) => {
    response.set('Cache-Control', 'no-store');
    let out;
    try {
      out = await subscribers().unsubscribe(request.params.token);
    } catch (error) {
      console.error('Unsubscribe failed:', error.code || error.name);
      return response.status(503).send('Unsubscribing is temporarily unavailable. Please try again later.');
    }
    if (!out) return sendLayoutPage(request, response.status(404), 'Unsubscribe', invalidLink);
    return sendLayoutPage(request, response, 'Unsubscribed', `${unsubscribeHead}
<section class="content-section">
  <p role="status">Done. ${escapeHtml(out.email)} won’t get any more newsletter emails.</p>
  <p>Changed your mind? You can sign up again on our <a href="/news#newsletter-signup">News page</a>.</p>
</section>`);
  });
// One newsletter issue (Michael's lib/newsletter.js). Only approved,
// published, not-hidden issues (v_public_newsletters); anything else is a
// 404. Stories and photos are filled only while their consent still allows
// the newsletter. Photos are short-lived signed links, so never cached; with
// S3 their bucket is added to img-src on this page only.
router.get('/news/:slug', async (request, response, next) => {
  let issue;
  try {
    issue = await newsletter().getPublished(request.params.slug);
  } catch (error) {
    console.error('Newsletter issue query failed:', error.code || error.name);
    return response.status(503).send('This newsletter is temporarily unavailable. Please try again later.');
  }
  if (!issue) return next();
  response.set('Cache-Control', 'no-store');
  if (process.env.STORAGE_DRIVER === 's3' && process.env.S3_BUCKET) {
    const s3 = `https://${process.env.S3_BUCKET}.s3.${process.env.AWS_REGION || 'us-west-2'}.amazonaws.com`;
    const csp = response.get('Content-Security-Policy');
    if (csp) response.set('Content-Security-Policy', csp.replace(/img-src ([^;]*)/, `img-src $1 ${s3}`));
  }
  const layout = await readFile(layoutFile, 'utf8');
  response.send(layout
    .replace('{{pageClass}}', () => '')
    .replace('{{title}}', () => pageTitle(issue.subject))
    .replace('{{staffLogin}}', () => request.app.locals.showDonorStaffLogin ? '<a href="/admin/login">Staff login</a>' : '')
    .replace('{{content}}', () => newsletter().renderNewsIssue(issue)));
});
router.get('/our-work', (_req, res) => res.redirect('/our-work/job-creation'));
router.get('/our-work/businesses', (_req, res) => res.redirect('/our-work/impact-map#impact-map-search'));
for (const [pillar, title] of Object.entries(pillarPages)) {
  router.get(`/our-work/${pillar}`, publicPage(title, `our-work/${pillar}.html`, { impact: pillar }));
}
router.get('/our-work/impact-map', publicPage('Businesses & Projects', 'our-work/impact-map.html', { map: true }));
router.get('/api/impact-map', async (_request, response) => {
  const result = await getImpactMap();
  response.set('Cache-Control', 'no-store').status(result.unavailable ? 503 : 200).json(result);
});
router.get('/accountability', publicPage('Accountability', 'accountability.html', { accountability: true }));
const contactPage = publicPage('Contact', 'contact.html', { inquiry: true });
router.get('/contact', contactPage);
const inquiryLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  handler: (_request, response) => response.status(429).send('Please wait an hour before trying to submit another inquiry.'),
});
router.post('/inquiries', inquiryLimiter, express.urlencoded({ extended: false, limit: '32kb', parameterLimit: 40 }),
  async (request, response) => {
    if (request.get('Sec-Fetch-Site') === 'cross-site') {
      return response.status(403).send('Open the contact page directly to send an inquiry.');
    }
    if (!inquiriesAvailable) return contactPage(request, response.status(503));
    if (request.body?.website) return response.redirect(303, '/contact?sent=1#inquiry');

    const { errors, values } = validateInquiry(request.body || {});
    response.locals.inquiry = { values, errors, sent: false };
    if (errors.length) return contactPage(request, response.status(422));
    let saved;
    try {
      saved = await saveInquiry(values);
    } catch (error) {
      console.error('Inquiry save failed:', error.code || error.name);
      errors.push('Please try again, or email the Honiara office.');
      return contactPage(request, response.status(503));
    }
    try {
      await sendInquiryEmails(saved);
    } catch (error) {
      console.error('Inquiry email status could not be recorded:', error.code || error.name);
    }
    // AI triage for staff (lib/crm-ai.js) starts once this response is sent,
    // so it never slows the form or makes it fail.
    response.once('finish', () => requireCjs('../lib/crm-ai.js').triageInBackground(saved.inquiryId));
    return response.redirect(303, '/contact?sent=1#inquiry');
  });
