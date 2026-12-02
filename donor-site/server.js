import 'dotenv/config';
import express from 'express';
import { rateLimit } from 'express-rate-limit';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { loadImpactMeasures, loadMapLocations } from './db/public-impact.js';
import { escapeHtml, renderImpactMap } from './impact-map.js';
import { renderContact, validateInquiry } from './inquiry-form.js';
import { inquiriesAvailable, saveInquiry, sendInquiryReceipt } from './db/inquiries.js';

const app = express();
const proxyHops = Number(process.env.INQUIRY_PROXY_HOPS);
if (Number.isSafeInteger(proxyHops) && proxyHops > 0) app.set('trust proxy', proxyHops);
const port = Number(process.env.PORT ?? 3000);
const publicDirectory = fileURLToPath(new URL('./public/', import.meta.url));
const pagesDirectory = new URL('./pages/', import.meta.url);
const layoutFile = new URL('layout.html', pagesDirectory);
const leafletDirectory = fileURLToPath(new URL('./node_modules/leaflet/dist/', import.meta.url));
const dayFormat = new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const numberFormat = new Intl.NumberFormat('en-US');
const pillarPages = {
  education: 'Education',
  'basic-needs': 'Basic needs',
  'job-creation': 'Job creation',
};
// Local-only page checklist from the project brief. Never show it to visitors.
const pageReminders = {
  'about.html': ['Add current board and leadership roles when confirmed; the founders are already listed.', 'Add current partners when their information is available.'],
  'our-work.html': ['Add an individual profile for each relevant business SR&amp;C helps start or support: what it does, people employed, start date, and progress toward self-sustaining. Confirm with SR&amp;C whether to include its own businesses, participant-started businesses, or both.', 'Add a university project board with open problems and an application path.'],
  'our-work/education.html': ['Add education goals, project details, and consented success stories.', 'Connect results to approved field entries.'],
  'our-work/basic-needs.html': ['Add goals, project details, and consented success stories for water, shelter, and other basic-needs work.', 'Connect results to approved field entries.'],
  'our-work/job-creation.html': ['Add goals, project details, and consented success stories.', 'Connect results to approved field entries and business profiles.'],
  'accountability.html': ['Add a verified explanation of where money goes, annual reports, and governance documents when SRCA supplies them.'],
  'contact.html': ['Add a named contact and link the full privacy policy when SRCA provides them.'],
};

function renderLocalReminders(request, file) {
  const items = pageReminders[file];
  const localAddress = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress);
  if (!items || !localAddress || !['localhost', '127.0.0.1', '[::1]'].includes(request.hostname)) return '';
  return `<aside class="preview-reminders" aria-label="Local preview content checklist"><h2>Content reminders</h2><p>For our local preview only — not for visitors.</p><ul>${items.map(item => `<li>${item}</li>`).join('')}</ul></aside>`;
}

function renderImpactDate(date) {
  return `<time datetime="${date}">${dayFormat.format(new Date(date))}</time>`;
}

function renderMetrics(metrics) {
  if (!metrics.length) return '';
  const rows = metrics.map(({ label, value, atLeast }) => {
    const qualifier = atLeast ? ' (at least)' : '';
    return `<div><dt>${escapeHtml(label)}${qualifier}</dt><dd>${numberFormat.format(value)}</dd></div>`;
  }).join('\n');
  return `<dl class="impact-metrics">${rows}</dl>`;
}

function renderImpact({ reported, fieldReports, unavailable }) {
  const report = renderMetrics(reported);
  const current = renderMetrics(fieldReports);
  const status = unavailable ? '<p>Field report figures are temporarily unavailable.</p>' : '';
  return report + (current ? `<h3>Field reports</h3>${current}` : '') + status;
}

async function getImpactMap() {
  try {
    return await loadMapLocations();
  } catch (error) {
    console.error('Impact map query failed:', error.code || error.name);
    return { locations: [], asOf: null, unavailable: true };
  }
}

function publicPage(title, file, { impact, map = false, inquiry = false } = {}) {
  const contentFile = new URL(file, pagesDirectory);

  return async (request, response) => {
    const [layout, content] = await Promise.all([
      readFile(layoutFile, 'utf8'),
      readFile(contentFile, 'utf8'),
    ]);

    let body = content;
    const hasImpact = impact && content.includes('{{impact}}');
    if (map || hasImpact) response.set('Cache-Control', 'no-store');
    if (hasImpact) {
      const figures = await loadImpactMeasures(impact);
      body = body.replace('{{impact}}', () => renderImpact(figures));
    }
    if (map) {
      const locations = await getImpactMap();
      body = body.replace('{{impactMap}}', () => renderImpactMap(locations, renderImpactDate));
    }
    if (inquiry) {
      response.set('Cache-Control', 'no-store');
      body = renderContact(body, {
        available: inquiriesAvailable,
        sent: request.query.sent === '1',
        values: { inquiryType: request.query.type },
        ...response.locals.inquiry,
      });
    }
    body += renderLocalReminders(request, file);
    response.send(layout
      .replace('{{pageClass}}', () => file === 'home.html' ? ' home-page' : '')
      .replace('{{title}}', () => title)
      .replace('{{content}}', () => body));
  };
}

app.disable('x-powered-by');
app.use('/assets/leaflet', express.static(leafletDirectory, { immutable: true, maxAge: '30d' }));
app.use(express.static(publicDirectory));
app.get('/home', publicPage('Home', 'home.html', { impact: 'headline' }));
app.get('/about', publicPage('About', 'about.html'));
app.get('/our-work', publicPage('Our Work', 'our-work.html'));
for (const [pillar, title] of Object.entries(pillarPages)) {
  app.get(`/our-work/${pillar}`, publicPage(title, `our-work/${pillar}.html`, { impact: pillar }));
}
app.get('/our-work/businesses', (_req, res) => res.redirect('/our-work#businesses'));
app.get('/our-work/impact-map', publicPage('Impact Map', 'our-work/impact-map.html', { map: true }));
app.get('/api/impact-map', async (_request, response) => {
  const result = await getImpactMap();
  response.set('Cache-Control', 'no-store').status(result.unavailable ? 503 : 200).json(result);
});
app.get('/accountability', publicPage('Accountability', 'accountability.html'));
const contactPage = publicPage('Contact', 'contact.html', { inquiry: true });
app.get('/contact', contactPage);
const inquiryLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  handler: (_request, response) => response.status(429).send('Please wait an hour before trying to submit another inquiry.'),
});
app.post('/inquiries', inquiryLimiter, express.urlencoded({ extended: false, limit: '32kb', parameterLimit: 40 }),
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
      await sendInquiryReceipt(saved);
    } catch (error) {
      console.error('Inquiry receipt status could not be recorded:', error.code || error.name);
    }
    return response.redirect(303, '/contact?sent=1#inquiry');
  });

app.listen(port, '127.0.0.1', () => {
  console.log(`Local preview: http://localhost:${port}`);
});
