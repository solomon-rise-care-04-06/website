import 'dotenv/config';
import express from 'express';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { loadImpactMeasures, loadMapLocations } from './db/public-impact.js';
import { escapeHtml, renderImpactMap } from './impact-map.js';

const app = express();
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
const inquiryTypes = {
  donor: 'Giving',
  funder: 'Funding',
  university: 'University partnership',
  business: 'Business partnership',
  volunteer_mentor: 'Volunteer or mentor',
  other: 'Other',
};


// Local-only page checklist from the project brief. Never show it to visitors.
const pageReminders = {
  'about.html': ['Add current board and leadership roles when confirmed; the founders are already listed.', 'Add current partners when their information is available.'],
  'our-work.html': ['Add an individual profile for each relevant business SR&amp;C helps start or support: what it does, people employed, start date, and progress toward self-sustaining. Confirm with SR&amp;C whether to include its own businesses, participant-started businesses, or both.', 'Add a university project board with open problems and an application path.'],
  'our-work/education.html': ['Add education goals, project details, and consented success stories.', 'Connect results to approved field entries.'],
  'our-work/basic-needs.html': ['Add goals, project details, and consented success stories for water, shelter, and other basic-needs work.', 'Connect results to approved field entries.'],
  'our-work/job-creation.html': ['Add goals, project details, and consented success stories.', 'Connect results to approved field entries and business profiles.'],
  'accountability.html': ['Add a verified explanation of where money goes, annual reports, and governance documents when SRCA supplies them.'],
  'contact.html': ['Add a named contact when SRCA confirms one.', 'Complete and connect the inquiry form, including required and conditional fields, privacy policy, and consent.', 'Ensure donor, university, and business paths prefill the inquiry type.'],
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
      const regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
      const countries = [];
      for (let a = 65; a <= 90; a++) for (let b = 65; b <= 90; b++) {
        const code = String.fromCharCode(a, b);
        const name = regionNames.of(code);
        if (name && name !== code) countries.push({ code, name });
      }
      countries.sort((a, b) => a.name.localeCompare(b.name));
      body = body.replace('{{countries}}', () => countries.map(({ code, name }) => `<option value="${code}">${escapeHtml(name)}</option>`).join('\n'));
      const options = Object.entries(inquiryTypes).map(([value, label]) => {
        const selected = request.query.type === value ? ' selected' : '';
        return `<option value="${value}"${selected}>${label}</option>`;
      });
      body = body.replace('{{inquiryOptions}}', () => options.join('\n'));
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
app.get('/contact', publicPage('Contact', 'contact.html', { inquiry: true }));

app.listen(port, '127.0.0.1', () => {
  console.log(`Local preview: http://localhost:${port}`);
});
