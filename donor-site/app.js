// IS 403 (public landing page): routes for the public site donors and partners
// see, mounted at / by routes/public.js. No login is needed for any page here.
// Main decision: pages are plain HTML files filled into one shared layout
// (pages/layout.html), so every page has the same header, footer and styles,
// and a failed database query shows a short notice instead of breaking the page.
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

function renderSignup({ open = false, subscribed = false, error, email = '' } = {}) {
  const panel = subscribed
    ? '<p role="status">Thanks for signing up. We’ll send you the next update.</p>'
    : `<p id="newsletter-signup-description">We’d love to keep in touch. About twice a month, we’ll share stories and updates from our team in the Solomon Islands.</p>
      ${error ? `<p class="srca-notice srca-notice--error" role="alert">${escapeHtml(error)}</p>` : ''}
      <form class="newsletter-subscribe-form" method="post" action="/news/subscribe#newsletter-signup" aria-label="Newsletter signup">
        <div class="srca-field">
          <label class="srca-label" for="newsletter-email">Email</label>
          <input class="srca-control" id="newsletter-email" type="email" name="email" autocomplete="email" maxlength="254" value="${escapeHtml(email)}" required autofocus>
        </div>
        <div hidden><label for="newsletter-website">Leave this blank</label><input id="newsletter-website" name="website" tabindex="-1" autocomplete="off"></div>
        <div class="newsletter-subscribe-consent">
          <input id="newsletter-consent" type="checkbox" name="consent" value="yes" required>
          <div><label for="newsletter-consent">I agree to receive newsletter emails.</label> <a href="/accountability#data-privacy">Privacy notice</a></div>
        </div>
        <button class="srca-button" type="submit">Sign up</button>
      </form>`;

  return `<div class="newsletter-subscribe" id="newsletter-signup">
    <a class="srca-button srca-button--secondary" href="/news?subscribe=1#newsletter-signup" aria-haspopup="dialog" aria-controls="newsletter-signup-dialog">Subscribe to Newsletter</a>
    <dialog class="newsletter-subscribe-panel srca-card" id="newsletter-signup-dialog"
      aria-labelledby="newsletter-signup-title"${subscribed ? '' : ' aria-describedby="newsletter-signup-description"'}${open || subscribed || error ? ' open' : ''}>
      <header class="newsletter-subscribe-header">
        <h2 class="srca-heading--hunter" id="newsletter-signup-title">Subscribe to Newsletter</h2>
        <form method="dialog">
          <button class="srca-icon-button newsletter-subscribe-close" type="submit" aria-label="Close"><span aria-hidden="true">×</span></button>
        </form>
      </header>
      ${panel}
    </dialog>
  </div>`;
}

function allowNewsletterPhotos(response) {
  if (process.env.STORAGE_DRIVER !== 's3' || !process.env.S3_BUCKET) return;
  const source = `https://${process.env.S3_BUCKET}.s3.${process.env.AWS_REGION || 'us-west-2'}.amazonaws.com`;
  const csp = response.get('Content-Security-Policy');
  if (csp) response.set('Content-Security-Policy', csp.replace(/img-src ([^;]*)/, `img-src $1 ${source}`));
}

// The footer's "Staff login" link is the only way from the public site to the
// staff side; the staff pages themselves are behind sign-in (routes/admin.js).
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
      const signup = renderSignup({
        ...response.locals.signup,
        open: request.query.subscribe === '1',
        subscribed: request.method === 'GET' && request.query.subscribed === '1',
      });
      let issues;
      try {
        issues = newsletter().renderNewsList(await newsletter().listPublished(), { afterLatest: signup });
        allowNewsletterPhotos(response);
      } catch (error) {
        console.error('Newsletter list query failed:', error.code || error.name);
        issues = '<p>Newsletter issues are temporarily unavailable.</p>' + signup;
      }
      body = body.replace('{{newsIssues}}', () => issues);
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
// "/" is a short branded welcome screen; its one button leads to /home, the
// full landing page with the mission, the three pillars and contact details.
router.get('/', (_req, res) => res.sendFile(join(publicDirectory, 'index.html')));
router.get('/home', publicPage('Home', 'home.html', { impact: 'headline' }));
router.get('/about', publicPage('About', 'about.html'));
router.get('/give', publicPage('Donate', 'give.html', { giving: true }));
const newsPage = publicPage('News', 'news.html', { news: true });
router.get('/news', newsPage);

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
    const retry = (status, error) => {
      response.locals.signup = { error, email };
      return newsPage(request, response.status(status));
    };
    if (request.body?.consent !== 'yes') return retry(422, 'Tick the box to agree to receive updates by email.');
    let result;
    try {
      result = await subscribers().subscribe({ email, source: 'signup' });
    } catch (error) {
      console.error('Newsletter signup failed:', error.code || error.name);
      return retry(503, 'Sign-up is temporarily unavailable. Please try again later.');
    }
    if (result.result === 'invalid') return retry(422, result.error);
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
  <p>You can still read every update on our <a href="/news">News page</a>.</p>
</section>`);
  });
// One newsletter issue (Michael's lib/newsletter.js). Only approved,
// published, not-hidden issues (v_public_newsletters); anything else is a
// 404. Stories and photos are filled only while their consent still allows
// the newsletter. Inline and standalone issues can show short-lived signed photos.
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
  allowNewsletterPhotos(response);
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
    // The public site has no session, so no CSRF token: refusing cross-site
    // posts (and the hourly rate limit above) blocks forms other sites submit.
    if (request.get('Sec-Fetch-Site') === 'cross-site') {
      return response.status(403).send('Open the contact page directly to send an inquiry.');
    }
    if (!inquiriesAvailable) return contactPage(request, response.status(503));
    // "website" is a hidden honeypot field. People never fill it; bots do,
    // and they get the normal thank-you page so they don't learn to skip it.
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
