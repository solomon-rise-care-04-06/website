// Newsletter / donor update, and the public /news page. Owner: Michael.
//
// Brief: "Turn approved field entries and stories for a period into a draft
// donor update or newsletter. Every figure in the draft links back to its
// source entry." A person approves everything before it reaches anyone
// outside SRCA.
//
// How a draft is made (createDraft):
//   1. Only APPROVED field entries dated in the period, at public projects
//      and businesses; PUBLISHED stories on those entries whose every
//      consent allows the newsletter; photos in v_public_photos whose every
//      consent also allows the newsletter.
//   2. Figures are computed in SQL (computeFigures), never by the AI: people
//      served and site visits per pillar, and each business's latest
//      reported month (employees, monthly revenue). Each figure keeps the
//      entry_ids it came from; those go into newsletter_source.
//   3. The AI (lib/ai.js, same driver as the Coach, feature newsletter_draft)
//      writes only the prose, from buildNewsletterPrompt(): the period,
//      pillar names, project and business names, figures as {fig:N}
//      placeholders with their labels and values, and stories as
//      {story:<id>} placeholders. Never story titles or bodies, people's
//      names, photos, GPS or consent data. The prompt also goes through
//      lib/scrub.js. The AI may not write a single digit itself: a reply
//      with a digit outside a placeholder is rejected (template instead).
//   4. AI down, slow (15 s cap), refused or unusable -> the built-in
//      template, with the same figures, ai_generated = false.
//
// Storage: body_html keeps the placeholders. They are filled when the page
// is shown (renderBody), from the database AT THAT MOMENT: figures from the
// issue's newsletter_source entries that are still approved, stories only
// if still published with every consent still allowing the newsletter,
// photos only from v_public_photos with newsletter consent. So withdrawing
// a consent drops that story or photo from every past issue at once.
//
// HTML is sanitized on save AND on render with a small allowlist
// (sanitizeBody). Images never come from the HTML itself: only a
// {photo:<id>} placeholder can become an <img>, built here.
const sanitizeHtml = require('sanitize-html');
const db = require('../db/pool');
const { createAi, AiUnavailableError } = require('./ai');
const { scrub } = require('./scrub');

const AI_TIMEOUT_MS = 15_000;
const MAX_DRAFT_PHOTOS = 3;   // photos a new draft gets
const MAX_PAGE_PHOTOS = 3;    // photos a page shows at most: 3 web-size photos (~150 KB each) + the page stay under 1 MB
const MAX_PERIOD_DAYS = 92;
const DEFAULT_PERIOD_DAYS = 14;
const LIMITS = { subject: 150, summary: 300, body: 50_000, reason: 200 };
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const UUID_RE = new RegExp(`^${UUID}$`, 'i');
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SLUG_RE = /^\d{4}-\d{2}-\d{2}-to-\d{4}-\d{2}-\d{2}$/;

// ---------------------------------------------------------------------------
// Dates (periods are calendar days in Honiara, where the work happens)
// ---------------------------------------------------------------------------
const honiaraDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Guadalcanal' });
const longDay = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const monthYear = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const numberFmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });

const toDay = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d).slice(0, 10));
const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

function defaultPeriod(now = new Date()) {
  const end = honiaraDay.format(now);
  return { start: addDays(end, -(DEFAULT_PERIOD_DAYS - 1)), end };
}

// "16–29 November 2026", "28 November – 4 December 2026"
function formatPeriod(start, end) {
  const a = new Date(`${toDay(start)}T00:00:00Z`);
  const b = new Date(`${toDay(end)}T00:00:00Z`);
  return longDay.formatRange(a, b);
}
const formatDay = (d) => longDay.format(new Date(`${toDay(d)}T00:00:00Z`));

function parsePeriod(startRaw, endRaw) {
  const start = String(startRaw || '').trim();
  const end = String(endRaw || '').trim();
  const valid = (d) => DATE_RE.test(d) && toDay(new Date(`${d}T00:00:00Z`)) === d;
  if (!valid(start) || !valid(end)) return { error: 'Enter the start and end dates as dates (YYYY-MM-DD).' };
  if (end < start) return { error: 'The end date must be on or after the start date.' };
  const days = (Date.parse(end) - Date.parse(start)) / 86_400_000 + 1;
  if (days > MAX_PERIOD_DAYS) return { error: `A newsletter can cover at most ${MAX_PERIOD_DAYS} days.` };
  return { start, end };
}

const slugFor = (start, end) => `${toDay(start)}-to-${toDay(end)}`;

// ---------------------------------------------------------------------------
// HTML: allowlist sanitizer and escaping
// ---------------------------------------------------------------------------
const SANITIZE = {
  allowedTags: ['p', 'h2', 'h3', 'ul', 'ol', 'li', 'strong', 'em', 'a'],
  allowedAttributes: { a: ['href'] },
  // https links, or relative links (no scheme). Not http:, javascript:,
  // data:, mailto: or protocol-relative //host links.
  allowedSchemes: ['https'],
  allowedSchemesAppliedToAttributes: ['href'],
  allowProtocolRelative: false,
  disallowedTagsMode: 'discard',
  // <script>/<style> contents are dropped along with the tags.
  nonTextTags: ['script', 'style', 'textarea', 'option', 'noscript', 'iframe', 'object', 'svg', 'math'],
};
const sanitizeBody = (html) => sanitizeHtml(String(html || ''), SANITIZE).trim();
const idsIn = (html, kind) => [...new Set([
  ...html.replace(/<[^>]*>/g, '\n').matchAll(new RegExp(`\\{${kind}:(${UUID})\\}`, 'gi')),
].map((m) => m[1].toLowerCase()))];
const hasBodyText = (html) => Boolean(
  html.replace(/<[^>]*>|\{[a-z]+:[^}]*\}|[\u200b-\u200d]/gi, '').trim(),
);

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// Escaped text that can't be mistaken for a placeholder later.
const escText = (s) => esc(s).replace(/[{}]/g, (c) => (c === '{' ? '&#123;' : '&#125;'));
// Subject and summary are plain text: no tags, no placeholders.
const plainLine = (s, max) => String(s || '').replace(/<[^>]*>/g, '').replace(/\{[a-z]+:[^}]*\}/gi, '')
  .replace(/\s+/g, ' ').trim().slice(0, max);

// ---------------------------------------------------------------------------
// Data for a period
// ---------------------------------------------------------------------------
// Shared joins: an entry's place (project or business, exactly one is set)
// and the pillar that place belongs to.
const PLACE_JOINS = `
  LEFT JOIN project p ON p.project_id = e.project_id
  LEFT JOIN business b ON b.business_id = e.business_id
  JOIN pillar pl ON pl.pillar_id = COALESCE(p.pillar_id, b.pillar_id)`;

// A story may be used only while it's published, its entry is still
// approved, and every consent linked to it allows the newsletter and hasn't
// been withdrawn.
const STORY_ALLOWED = `
  s.status = 'published'
  AND EXISTS (SELECT 1 FROM field_entry se WHERE se.entry_id = s.entry_id AND se.review_status = 'approved')
  AND NOT EXISTS (
    SELECT 1 FROM story_consent sc JOIN consent_record c ON c.consent_id = sc.consent_id
    WHERE sc.story_id = s.story_id AND (NOT c.allow_newsletter OR c.withdrawn_at IS NOT NULL))`;

// A photo may be used only if v_public_photos shows it (approved entry,
// uploaded, not withdrawn, website consent for everyone in it) AND every
// consent on it also allows the newsletter.
const PHOTO_ALLOWED = `
  NOT EXISTS (
    SELECT 1 FROM photo_consent pc JOIN consent_record c ON c.consent_id = pc.consent_id
    WHERE pc.photo_id = ph.photo_id AND (NOT c.allow_newsletter OR c.withdrawn_at IS NOT NULL))`;

async function periodEntries(q, start, end) {
  const { rows } = await q(
    `SELECT e.entry_id, e.entry_type, e.entry_date, e.feature_in_newsletter,
            COALESCE(p.name, b.name) AS place_name,
            CASE WHEN e.business_id IS NULL THEN 'project' ELSE 'business' END AS place_kind,
            pl.name AS pillar_name, pl.sort_order
     FROM field_entry e ${PLACE_JOINS}
     WHERE e.review_status = 'approved' AND e.entry_date BETWEEN $1 AND $2
       AND COALESCE(p.is_public, b.is_public)
     ORDER BY e.feature_in_newsletter DESC, e.entry_date, e.entry_id`, [start, end]);
  return rows;
}

// Figures from SQL. entryIds: the candidate entries (a period's, or an
// issue's newsletter_source); only those STILL approved count. Numbered 1..n
// in a fixed order: people served per pillar, site visits per pillar, then
// each business's latest reported month (employees, monthly revenue).
async function computeFigures(q, entryIds) {
  if (!entryIds.length) return [];
  const { rows } = await q(
    `WITH src AS (
       SELECT e.entry_id, e.entry_type, e.entry_date, e.people_served, e.business_id,
              pl.pillar_id, pl.name AS pillar_name, pl.sort_order
       FROM field_entry e ${PLACE_JOINS}
       WHERE e.entry_id = ANY($1::uuid[]) AND e.review_status = 'approved'
     ),
     latest AS (   -- each business's most recent reported month among these entries
       SELECT DISTINCT ON (s.business_id) s.business_id, s.entry_id, bz.name,
              m.employee_count, m.revenue_sbd, m.reporting_month
       FROM src s
       JOIN business_metric m ON m.entry_id = s.entry_id
       JOIN business bz ON bz.business_id = s.business_id
       WHERE s.entry_type = 'business_metrics'
       ORDER BY s.business_id, m.reporting_month DESC, s.entry_date DESC, s.entry_id
     )
     SELECT 1 AS grp, sort_order AS ord, pillar_name AS name, 0 AS sub, 'people_served' AS metric,
            SUM(people_served)::numeric AS value, NULL::date AS month,
            array_agg(entry_id::text ORDER BY entry_date, entry_id) AS entry_ids
     FROM src WHERE people_served IS NOT NULL
     GROUP BY pillar_id, pillar_name, sort_order
     UNION ALL
     SELECT 2, sort_order, pillar_name, 0, 'site_visits', COUNT(*)::numeric, NULL::date,
            array_agg(entry_id::text ORDER BY entry_date, entry_id)
     FROM src WHERE entry_type = 'visit'
     GROUP BY pillar_id, pillar_name, sort_order
     UNION ALL
     SELECT 3, business_id, name, 1, 'employees', employee_count::numeric, reporting_month, ARRAY[entry_id::text]
     FROM latest WHERE employee_count IS NOT NULL
     UNION ALL
     SELECT 3, business_id, name, 2, 'monthly_revenue', revenue_sbd, reporting_month, ARRAY[entry_id::text]
     FROM latest WHERE revenue_sbd IS NOT NULL
     ORDER BY grp, ord, name, sub`, [entryIds]);
  return rows.map((r, i) => ({
    n: i + 1,
    metric: r.metric,
    subject: r.name,
    month: r.month ? toDay(r.month) : null,
    value: Number(r.value),
    label: figureLabel(r),
    entryIds: r.entry_ids,
    key: JSON.stringify([r.metric, r.grp === 3 ? r.ord : r.name, r.month ? toDay(r.month) : null]),
  }));
}

function figureLabel(r) {
  const month = r.month ? monthYear.format(new Date(`${toDay(r.month)}T00:00:00Z`)) : '';
  switch (r.metric) {
    case 'people_served': return `People served: ${r.name}`;
    case 'site_visits': return `Site visits: ${r.name}`;
    case 'employees': return `People employed at ${r.name} (${month})`;
    default: return `Monthly revenue in SBD at ${r.name} (${month})`;
  }
}
const formatFigure = (f) => numberFmt.format(f.value);

async function periodStories(q, start, end) {
  const { rows } = await q(
    `SELECT s.story_id, e.entry_id, e.feature_in_newsletter, COALESCE(p.name, b.name) AS place_name, pl.name AS pillar_name
     FROM story s
     JOIN field_entry e ON e.entry_id = s.entry_id ${PLACE_JOINS}
     WHERE e.review_status = 'approved' AND e.entry_date BETWEEN $1 AND $2
       AND COALESCE(p.is_public, b.is_public) AND ${STORY_ALLOWED}
     ORDER BY e.feature_in_newsletter DESC, e.entry_date, s.story_id`, [start, end]);
  return rows;
}

async function periodPhotos(q, start, end) {
  const { rows } = await q(
    `SELECT ph.photo_id, ph.entry_id
     FROM v_public_photos ph
     JOIN field_entry e ON e.entry_id = ph.entry_id ${PLACE_JOINS}
     WHERE e.entry_date BETWEEN $1 AND $2 AND COALESCE(p.is_public, b.is_public) AND ${PHOTO_ALLOWED}
     ORDER BY e.feature_in_newsletter DESC, e.entry_date DESC, ph.created_at, ph.photo_id
     LIMIT ${MAX_DRAFT_PHOTOS}`, [start, end]);
  return rows;
}

// Shared photo lookup for the picker, the publish check and public rendering.
async function eligiblePhotos(q, { ids = null, newsletterId = null }) {
  if (ids?.length === 0) return [];
  const { rows } = await q(
    `SELECT ph.photo_id, ph.entry_id, ph.alt_text, ph.width_px, ph.height_px
     FROM v_public_photos ph
     WHERE ($1::uuid[] IS NULL OR ph.photo_id = ANY($1))
       AND ($2::int IS NULL OR EXISTS (
         SELECT 1 FROM newsletter_source ns WHERE ns.newsletter_id = $2 AND ns.entry_id = ph.entry_id
       ))
       AND ${PHOTO_ALLOWED}
     ORDER BY ph.created_at, ph.photo_id`, [ids, newsletterId]);
  return rows;
}

async function issueSources(q, id) {
  const { rows } = await q(
    `SELECT e.entry_id, e.entry_date, e.entry_type, e.review_status, COALESCE(p.name, b.name) AS place_name
     FROM newsletter_source ns
     JOIN field_entry e ON e.entry_id = ns.entry_id
     LEFT JOIN project p ON p.project_id = e.project_id
     LEFT JOIN business b ON b.business_id = e.business_id
     WHERE ns.newsletter_id = $1
     ORDER BY e.entry_date, e.entry_id`, [id]);
  return rows.map((e) => ({ ...e, entry_date: toDay(e.entry_date) }));
}

// Names the scrubber removes if they ever slip into the prompt: everyone in
// the consent records of these entries, and their guardians (the people the
// work is for). Nothing here is ever put INTO the prompt.
async function namesToScrub(q, entryIds) {
  if (!entryIds.length) return [];
  const { rows } = await q(
    `SELECT c.person_name AS a, c.guardian_name AS b FROM consent_record c
     WHERE c.consent_id IN (
       SELECT pc.consent_id FROM photo_consent pc JOIN photo ph ON ph.photo_id = pc.photo_id WHERE ph.entry_id = ANY($1::uuid[])
       UNION SELECT sc.consent_id FROM story_consent sc JOIN story s ON s.story_id = sc.story_id WHERE s.entry_id = ANY($1::uuid[]))`,
    [entryIds]);
  return rows.flatMap((r) => [r.a, r.b]).filter(Boolean);
}

// ---------------------------------------------------------------------------
// The AI prompt. Pure: same input, same output, nothing else read.
// ---------------------------------------------------------------------------
const SYSTEM = `You write a short update for supporters of Solomon Rise and Care Association (SRCA), a charity in the Solomon Islands. SRCA staff check and edit it before anyone outside SRCA sees it.

Rules:
- Use only the facts given. Never invent numbers, names, events, places or quotes.
- Never write a digit. Every number must be one of the figure placeholders exactly as given, for example {fig:2}, used only where its label fits.
- Refer to a story only by its placeholder, for example {story:...}, and put each one alone in its own <p> paragraph.
- Don't write dates: the page already shows the period.
- Warm, plain English, about 150 to 250 words. Start with the highlighted places, if there are any.

Reply in exactly this format:
SUBJECT: one line, at most 90 characters
SUMMARY: one or two sentences, at most 250 characters
BODY:
the update as HTML using only <p>, <h2>, <h3>, <ul>, <li>, <strong> and <em>`;

// input: { period: {start, end}, pillars: [name], places: [{ name, kind, pillar, featured }],
//          figures: [{ n, label, value }], stories: [{ storyId, place, pillar, featured }],
//          scrubNames: [name] }
// returns { system, prompt }
function buildNewsletterPrompt({ period, pillars = [], places = [], figures = [], stories = [], scrubNames = [] }) {
  const lines = [
    `Period: ${formatPeriod(period.start, period.end)}`,
    `SRCA's pillars: ${pillars.join(', ') || 'none'}`,
    '',
    'Places with approved field reports:',
    ...(places.length ? places.map((p) => `- ${p.name} (${p.kind}, ${p.pillar})${p.featured ? ': HIGHLIGHT FIRST' : ''}`) : ['- none']),
    '',
    'Figures (use the placeholder, never the number):',
    ...(figures.length ? figures.map((f) => `- {fig:${f.n}} = ${numberFmt.format(f.value)}: ${f.label}`) : ['- none']),
    '',
    'Stories (use the placeholder alone in its own paragraph):',
    ...(stories.length ? stories.map((s) => `- {story:${s.storyId}}: a story from ${s.place} (${s.pillar})${s.featured ? ', HIGHLIGHT FIRST' : ''}`) : ['- none']),
  ];
  // Placeholders are protected while scrubbing: an id or a number like
  // 1,234 must reach the AI intact, even where it looks like a phone number.
  const kept = [];
  const guarded = lines.join('\n').replace(/\{(?:fig|story):[^}]+\}/g, (m) => `\u0000${kept.push(m) - 1}\u0000`);
  const prompt = scrub(guarded, { names: scrubNames }).replace(/\u0000(\d+)\u0000/g, (_, i) => kept[Number(i)]);
  return { system: SYSTEM, prompt };
}

// The AI's reply -> { subject, summary, body } or { invalid: reason }.
function parseAiDraft(text, { figureNumbers, storyIds }) {
  const raw = String(text || '');
  const subject = (raw.match(/^\s*SUBJECT:\s*(.+)$/im) || [])[1] || '';
  const summary = (raw.match(/^\s*SUMMARY:\s*(.+)$/im) || [])[1] || '';
  const bodyMatch = raw.match(/^\s*BODY:\s*\n?([\s\S]*)$/im);
  let body = bodyMatch ? bodyMatch[1] : raw.replace(/^\s*(SUBJECT|SUMMARY):.*$/gim, '');
  if (!/<[a-z]/i.test(body)) body = body.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean).map((p) => `<p>${esc(p)}</p>`).join('\n');
  body = sanitizeBody(body)
    .replace(/\{fig:(\d+)\}/g, (m, n) => (figureNumbers.has(Number(n)) ? m : ''))
    .replace(/\{story:([^}]*)\}/gi, (m, id) => (storyIds.has(id.toLowerCase()) ? `{story:${id.toLowerCase()}}` : ''))
    .replace(/\{photo:[^}]*\}/gi, '');
  const outside = `${subject}\n${summary}\n${body.replace(/\{(?:fig|story):[^}]*\}/g, '')}`;
  if (/\d/.test(outside)) return { invalid: 'the AI wrote a number itself' };
  if (!body.replace(/<[^>]*>/g, '').trim()) return { invalid: 'the AI reply had no text' };
  return { subject: plainLine(subject, LIMITS.subject), summary: plainLine(summary, LIMITS.summary), body };
}

// ---------------------------------------------------------------------------
// The built-in template: same figures, no AI.
// ---------------------------------------------------------------------------
function templateDraft({ period, places, figures, stories }) {
  const range = formatPeriod(period.start, period.end);
  const parts = [`<p>Here is what Solomon Rise and Care’s field teams reported from ${esc(range)}. Every number below comes from field entries that SRCA staff checked and approved.</p>`];
  const featured = places.filter((p) => p.featured);
  if (featured.length) {
    parts.push('<h2>Highlights</h2>', `<ul>${featured.map((p) => `<li>${esc(p.name)} (${esc(p.pillar)})</li>`).join('')}</ul>`);
  }
  const byPillar = new Map();
  for (const f of figures.filter((x) => x.metric === 'people_served' || x.metric === 'site_visits')) {
    if (!byPillar.has(f.subject)) byPillar.set(f.subject, {});
    byPillar.get(f.subject)[f.metric] = f.n;
  }
  for (const [pillar, f] of byPillar) {
    const bits = [];
    if (f.people_served) bits.push(`{fig:${f.people_served}} people served`);
    if (f.site_visits) bits.push(`{fig:${f.site_visits}} site visits`);
    parts.push(`<h2>${esc(pillar)}</h2>`, `<p>${bits.join(' and ')}.</p>`);
  }
  const businesses = new Map();
  for (const f of figures.filter((x) => x.metric === 'employees' || x.metric === 'monthly_revenue')) {
    const key = `${f.subject}|${f.month}`;
    if (!businesses.has(key)) businesses.set(key, { name: f.subject, month: f.month });
    businesses.get(key)[f.metric] = f.n;
  }
  if (businesses.size) {
    const items = [...businesses.values()].map((b) => {
      const bits = [];
      if (b.employees) bits.push(`{fig:${b.employees}} people employed`);
      if (b.monthly_revenue) bits.push(`monthly revenue of SBD {fig:${b.monthly_revenue}}`);
      return `<li><strong>${esc(b.name)}</strong> (${esc(monthYear.format(new Date(`${b.month}T00:00:00Z`)))}): ${bits.join(', ')}</li>`;
    });
    parts.push('<h2>Small businesses</h2>', `<ul>${items.join('')}</ul>`);
  }
  if (stories.length) {
    parts.push('<h2>Stories from the field</h2>', ...stories.map((s) => `<p>{story:${s.storyId}}</p>`));
  }
  return {
    subject: plainLine(`SRCA field update, ${range}`, LIMITS.subject),
    summary: plainLine(`What SRCA’s field teams reported from ${range}: people served, site visits and small-business results, from approved field entries.`, LIMITS.summary),
    body: sanitizeBody(parts.join('\n')),
  };
}

// After the AI's prose: any story it didn't place, the figures it didn't
// use (so every figure appears, with its source), and the photos.
function completeBody(body, { figures, stories, photos }) {
  let out = body;
  const missingStories = stories.filter((s) => !out.includes(`{story:${s.storyId}}`));
  if (missingStories.length) out += `\n<h2>Stories from the field</h2>\n${missingStories.map((s) => `<p>{story:${s.storyId}}</p>`).join('\n')}`;
  const unused = figures.filter((f) => !new RegExp(`\\{fig:${f.n}\\}`).test(out));
  if (unused.length) out += `\n<h2>In numbers</h2>\n<ul>${unused.map((f) => `<li>${esc(f.label)}: {fig:${f.n}}</li>`).join('')}</ul>`;
  if (photos.length) out += `\n<h2>From the field</h2>\n${photos.map((p) => `<p>{photo:${p.photo_id}}</p>`).join('\n')}`;
  return sanitizeBody(out);
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new AiUnavailableError(`Newsletter draft passed the ${ms} ms cap`, null, { timedOut: true })), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// ---------------------------------------------------------------------------
// Transactions + audit (same pattern as lib/staff-actions.js)
// ---------------------------------------------------------------------------
async function withTransaction(fn) {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

async function audit(client, { userId, action, recordId, details, ip }) {
  await client.query(
    `INSERT INTO audit_log (user_id, action, table_name, record_id, details, ip_address)
     VALUES ($1, $2, 'newsletter', $3, $4, $5)`,
    [userId, action, String(recordId), details, ip || null]);
}

// ---------------------------------------------------------------------------
// Staff actions
// ---------------------------------------------------------------------------
// makeAi(timeoutMs) builds the AI client; tests inject a stub.
async function createDraft({ start, end, userId, ip, makeAi = (timeoutMs) => createAi({ timeoutMs }), timeoutMs = AI_TIMEOUT_MS }) {
  const period = parsePeriod(start, end);
  if (period.error) return { result: 'invalid', error: period.error };
  const q = (text, params) => db.query(text, params);

  const existing = await q(`SELECT newsletter_id FROM newsletter WHERE period_start = $1 AND period_end = $2`, [period.start, period.end]);
  if (existing.rowCount) return { result: 'exists', id: existing.rows[0].newsletter_id };

  const entries = await periodEntries(q, period.start, period.end);
  const [figures, storyRows, photos] = await Promise.all([
    computeFigures(q, entries.map((e) => e.entry_id)),
    periodStories(q, period.start, period.end),
    periodPhotos(q, period.start, period.end),
  ]);
  if (!figures.length && !storyRows.length && !photos.length) return { result: 'empty' };

  const placeMap = new Map();
  for (const e of entries) {
    const key = `${e.place_kind}|${e.place_name}`;
    const p = placeMap.get(key) || { name: e.place_name, kind: e.place_kind, pillar: e.pillar_name, featured: false, sort: e.sort_order };
    p.featured ||= e.feature_in_newsletter;
    placeMap.set(key, p);
  }
  const places = [...placeMap.values()].sort((a, b) => (b.featured - a.featured) || (a.sort - b.sort) || a.name.localeCompare(b.name));
  const stories = storyRows.map((s) => ({ storyId: s.story_id, place: s.place_name, pillar: s.pillar_name, featured: s.feature_in_newsletter }));
  const pillars = (await q(`SELECT name FROM pillar ORDER BY sort_order`)).rows.map((r) => r.name);
  const sourceIds = [...new Set([...figures.flatMap((f) => f.entryIds), ...storyRows.map((s) => s.entry_id), ...photos.map((p) => p.entry_id)])];

  let draft = null;
  let fallbackReason = null;
  try {
    const { system, prompt } = buildNewsletterPrompt({
      period, pillars, places, figures, stories, scrubNames: await namesToScrub(q, sourceIds),
    });
    const ai = makeAi(timeoutMs);
    const out = await withTimeout(ai.complete({ feature: 'newsletter_draft', system, prompt, maxTokens: 4000 }), timeoutMs);
    const parsed = parseAiDraft(out.text, { figureNumbers: new Set(figures.map((f) => f.n)), storyIds: new Set(stories.map((s) => s.storyId)) });
    if (parsed.invalid) fallbackReason = parsed.invalid;
    else draft = parsed;
  } catch (err) {
    if (!(err instanceof AiUnavailableError || err?.name === 'AiUnavailableError')) throw err;
    fallbackReason = err.timedOut ? 'the AI took longer than 15 seconds' : 'the AI service was unavailable';
  }
  const aiGenerated = Boolean(draft);
  const base = draft || templateDraft({ period, places, figures, stories });
  if (aiGenerated) {
    const fallback = templateDraft({ period, places, figures, stories });
    base.subject ||= fallback.subject;
    base.summary ||= fallback.summary;
  }
  // The template already places every figure and story; the AI's prose may not.
  const body = completeBody(base.body, { figures, stories: aiGenerated ? stories : [], photos });

  try {
    const id = await withTransaction(async (client) => {
      const { rows: [row] } = await client.query(
        `INSERT INTO newsletter (period_start, period_end, subject, summary, body_html, ai_generated)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING newsletter_id`,
        [period.start, period.end, base.subject, base.summary, body, aiGenerated]);
      await client.query(
        `INSERT INTO newsletter_source (newsletter_id, entry_id) SELECT $1, unnest($2::uuid[])`, [row.newsletter_id, sourceIds]);
      await audit(client, {
        userId, ip, action: 'newsletter_create', recordId: row.newsletter_id,
        details: { period_start: period.start, period_end: period.end, ai_generated: aiGenerated, fallback_reason: fallbackReason,
          figures: figures.length, source_entries: sourceIds.length, stories: stories.length, photos: photos.length },
      });
      return row.newsletter_id;
    });
    return { result: 'ok', id, aiGenerated, fallbackReason };
  } catch (err) {
    if (err.code === '23505') {
      const again = await q(`SELECT newsletter_id FROM newsletter WHERE period_start = $1 AND period_end = $2`, [period.start, period.end]);
      if (again.rowCount) return { result: 'exists', id: again.rows[0].newsletter_id };
    }
    throw err;
  }
}

async function saveDraft({ id, subject, summary, body }) {
  const html = String(body || '');
  const cleanSummary = plainLine(summary);
  if (String(summary || '').trim().length > LIMITS.summary) {
    return { result: 'invalid', error: `Keep the summary to ${LIMITS.summary} characters or fewer.` };
  }
  if (html.length > LIMITS.body) return { result: 'invalid', error: 'The text is too long.' };
  const { rowCount } = await db.query(
    `UPDATE newsletter SET subject = $2, summary = $3, body_html = $4
     WHERE newsletter_id = $1 AND status = 'draft'`,
    [id, plainLine(subject, LIMITS.subject), cleanSummary, sanitizeBody(html)]);
  return { result: rowCount ? 'ok' : 'not_draft' };
}

function publicationChecklist(n, body, hasSource) {
  return [
    { label: 'Summary (1–300 characters)', met: Boolean(plainLine(n.summary)) && n.summary.trim().length <= LIMITS.summary },
    { label: 'Text that remains after formatting is cleaned up', met: hasBodyText(body) },
    { label: 'At least one source entry', met: hasSource },
  ];
}

async function approveAndPublish({ id, userId, ip }) {
  return withTransaction(async (client) => {
    const { rows: [n] } = await client.query(`SELECT * FROM newsletter WHERE newsletter_id = $1 FOR UPDATE`, [id]);
    if (!n) return { result: 'not_found' };
    if (n.status !== 'draft') return { result: 'not_draft' };
    const body = sanitizeBody(n.body_html);
    const q = client.query.bind(client);
    const { rowCount } = await q('SELECT 1 FROM newsletter_source WHERE newsletter_id = $1 LIMIT 1', [id]);
    const checklist = publicationChecklist(n, body, rowCount > 0);
    if (!plainLine(n.subject) || checklist.some((item) => !item.met)) {
      return { result: 'incomplete', error: 'Save a subject and complete the publishing checklist before approving.' };
    }
    const slug = slugFor(n.period_start, n.period_end);
    await client.query(
      `UPDATE newsletter SET status = 'approved', approved_by = $2, approved_at = now(), slug = $3, web_published_at = now()
       WHERE newsletter_id = $1`, [id, userId, slug]);
    // The same click emails it: one email_log row per current subscriber,
    // approved by this person. sendIssue() sends them after the commit.
    // The unique index email_log_newsletter_once makes a second row for the
    // same person impossible, so a double click or a retry never sends twice.
    const { rowCount: recipients } = await client.query(
      `INSERT INTO email_log (template, to_address, contact_id, newsletter_id, subject, status, sent_by, approved_by, approved_at)
       SELECT 'newsletter', c.email, c.contact_id, $1, $2, 'approved', $3, $3, now()
       FROM contact c
       WHERE c.newsletter_opt_in AND c.unsubscribed_at IS NULL
       ON CONFLICT (newsletter_id, contact_id) WHERE template = 'newsletter' DO NOTHING`,
      [id, plainLine(n.subject, LIMITS.subject), userId]);
    await client.query('UPDATE newsletter SET recipient_count = $2 WHERE newsletter_id = $1', [id, recipients]);
    await audit(client, { userId, ip, action: 'newsletter_publish', recordId: id, details: { slug, subject: n.subject, recipients } });
    return { result: 'ok', slug, recipients };
  });
}

// ---------------------------------------------------------------------------
// Email (after "Approve and publish"). Owner: Frankie.
// ---------------------------------------------------------------------------
// Every email is rendered HERE, at send time, from the database, by the
// same renderBody() /news uses: approved figures only, stories only while
// every consent still allows the newsletter. Nothing from the draft is
// copied into email_log.body_text, so a consent withdrawn after approval
// still keeps that story out of every email not yet sent. No AI call.
const { renderEmail } = require('./newsletter-email');

// The real sender (donor-site's SES sendEmail) is loaded on first use; tests
// swap it with setSender(). It returns a message id, or undefined on failure.
let sender = null;
async function send(email) {
  if (sender) return sender(email);
  const { sendEmail } = await import('../donor-site/db/inquiries.js');
  return sendEmail(email);
}
const setSender = (fn) => { sender = fn; };

// About one email a second: well under SES's 14/second limit for this
// account, and kind to a small list. Tests set NEWSLETTER_SEND_INTERVAL_MS=0.
const sendIntervalMs = () => {
  const ms = Number(process.env.NEWSLETTER_SEND_INTERVAL_MS);
  return Number.isFinite(ms) && ms >= 0 ? ms : 1000;
};
// The master switch for newsletter email. Off unless NEWSLETTER_SEND_ENABLED
// is exactly 'true': approving an issue still queues its email_log rows
// (status 'approved'), but nothing is sent. Read on every call, so changing
// the Beanstalk setting takes effect without a code change. Turn it on, then
// press "Resume sending" on an issue to send what was queued.
const sendEnabled = () => process.env.NEWSLETTER_SEND_ENABLED === 'true';
const siteBase = () => String(process.env.ADMIN_BASE_URL || 'https://www.solomonrisecare.com').replace(/\/+$/, '');
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// One issue's email body, rendered now. No photos (signed links expire);
// renderBody drops photo placeholders when it has no photos.
async function renderIssueEmailBody(issue) {
  const body = sanitizeBody(issue.body_html);
  const sources = await issueSources(currentQuery, issue.newsletter_id);
  const [figures, stories] = await Promise.all([
    computeFigures(currentQuery, sources.map((e) => e.entry_id)),
    allowedStories(idsIn(body, 'story')),
  ]);
  return renderBody(body, { figures, stories, photos: new Map(), coverId: null });
}

function buildIssueEmail(issue, bodyHtml, token) {
  const base = siteBase();
  const unsubscribeUrl = `${base}/news/unsubscribe/${token}`;
  const email = renderEmail(
    { subject: issue.subject, summary: issue.summary, periodLabel: formatPeriod(issue.period_start, issue.period_end), bodyHtml },
    { issueUrl: `${base}/news/${issue.slug}`, unsubscribeUrl },
  );
  return {
    ...email,
    unsubscribeUrl,
    headers: { 'List-Unsubscribe': `<${unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
  };
}

// Sends every waiting ('approved') recipient row of one issue, one at a
// time. Each row is claimed with FOR UPDATE SKIP LOCKED, so two runs (a
// retry while sending, or two servers) never send the same row. Stops if
// the issue is hidden from /news partway through. When nothing is left
// waiting, the issue's status becomes 'sent'.
async function sendIssue(id, { intervalMs = sendIntervalMs() } = {}) {
  const tally = { sent: 0, failed: 0, skipped: 0, stopped: false, disabled: false };
  if (!sendEnabled()) { tally.disabled = true; return tally; }
  for (;;) {
    // Checked before every email, so switching it off stops a send midway.
    if (!sendEnabled()) { tally.disabled = true; tally.stopped = true; break; }
    const { rows: [issue] } = await db.query(
      `SELECT newsletter_id, slug, subject, summary, period_start, period_end, body_html, web_published_at, web_hidden_at
       FROM newsletter WHERE newsletter_id = $1`, [id]);
    if (!issue || !issue.web_published_at || issue.web_hidden_at) { tally.stopped = true; break; }

    const client = await db.pool.connect();
    let claimed = false;
    try {
      await client.query('BEGIN');
      const { rows: [row] } = await client.query(
        `SELECT l.email_id, l.to_address, l.contact_id, c.unsubscribe_token, c.unsubscribed_at, c.newsletter_opt_in
         FROM email_log l JOIN contact c ON c.contact_id = l.contact_id
         WHERE l.newsletter_id = $1 AND l.template = 'newsletter' AND l.status = 'approved'
         ORDER BY l.email_id
         FOR UPDATE OF l SKIP LOCKED LIMIT 1`, [id]);
      if (row) {
        claimed = true;
        if (row.unsubscribed_at || !row.newsletter_opt_in) {
          // Unsubscribed after approval: don't send, and don't count it as a failure.
          await client.query(`UPDATE email_log SET status = 'skipped' WHERE email_id = $1`, [row.email_id]);
          tally.skipped += 1;
        } else {
          let token = row.unsubscribe_token;
          if (!token) {
            ({ rows: [{ unsubscribe_token: token }] } = await client.query(
              `UPDATE contact SET unsubscribe_token = gen_random_uuid() WHERE contact_id = $1 RETURNING unsubscribe_token`, [row.contact_id]));
          }
          const email = buildIssueEmail(issue, await renderIssueEmailBody(issue), token);
          const messageId = await send({
            to: row.to_address, subject: email.subject, body: email.text, html: email.html, headers: email.headers,
            from: process.env.NEWSLETTER_FROM_EMAIL || undefined, replyTo: process.env.INQUIRY_REPLY_TO_EMAIL || undefined,
            label: 'newsletter',
          }).catch(() => undefined);
          if (messageId) {
            await client.query(
              `UPDATE email_log SET status = 'sent', sent_at = now(), ses_message_id = $2 WHERE email_id = $1`,
              [row.email_id, String(messageId).slice(0, 100)]);
            tally.sent += 1;
          } else {
            await client.query(`UPDATE email_log SET status = 'failed' WHERE email_id = $1`, [row.email_id]);
            tally.failed += 1;
          }
        }
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
    if (!claimed) break;
    if (intervalMs) await sleep(intervalMs);
  }
  if (!tally.stopped) {
    await db.query(
      `UPDATE newsletter n SET status = 'sent', sent_at = COALESCE(n.sent_at, now())
       WHERE n.newsletter_id = $1 AND n.status = 'approved' AND n.web_hidden_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM email_log l WHERE l.newsletter_id = n.newsletter_id AND l.template = 'newsletter' AND l.status = 'approved')
         AND EXISTS (SELECT 1 FROM email_log l WHERE l.newsletter_id = n.newsletter_id AND l.template = 'newsletter' AND l.status = 'sent')`,
      [id]);
  }
  return tally;
}

// Started by the route after the approval commits, without waiting: a list
// of 200 takes about 3 minutes, longer than the load balancer's 60-second
// request timeout. One run per issue per server at a time.
const sendingNow = new Set();
function sendInBackground(id) {
  if (!sendEnabled() || sendingNow.has(id)) return false;
  sendingNow.add(id);
  setImmediate(() => {
    sendIssue(id)
      .catch((err) => console.error('Newsletter send failed:', err.code || err.name))
      .finally(() => sendingNow.delete(id));
  });
  return true;
}

// "Retry failed": failed rows go back to waiting, for people still
// subscribed, on an issue still on /news. Returns how many.
async function retryFailed({ id, userId, ip }) {
  return withTransaction(async (client) => {
    const { rows: [n] } = await client.query(
      'SELECT web_published_at, web_hidden_at FROM newsletter WHERE newsletter_id = $1 FOR UPDATE', [id]);
    if (!n) return { result: 'not_found' };
    if (!n.web_published_at || n.web_hidden_at) return { result: 'not_on_web' };
    const { rowCount } = await client.query(
      `UPDATE email_log l SET status = 'approved', approved_by = $2, approved_at = now()
       FROM contact c
       WHERE c.contact_id = l.contact_id AND l.newsletter_id = $1 AND l.template = 'newsletter' AND l.status = 'failed'
         AND c.newsletter_opt_in AND c.unsubscribed_at IS NULL`, [id, userId]);
    // Rows still 'approved' (waiting) are resumed too: they're left behind
    // when a deploy or restart stops the sender partway through a run.
    const { rows: [{ n: waiting }] } = await client.query(
      `SELECT count(*)::int AS n FROM email_log
       WHERE newsletter_id = $1 AND template = 'newsletter' AND status = 'approved'`, [id]);
    if (rowCount || waiting) {
      await audit(client, { userId, ip, action: 'newsletter_retry', recordId: id, details: { rows: rowCount, waiting: waiting - rowCount } });
    }
    return { result: 'ok', retried: rowCount, waiting: waiting - rowCount };
  });
}

async function emailStats(id) {
  const { rows } = await db.query(
    `SELECT status, count(*)::int AS n FROM email_log
     WHERE newsletter_id = $1 AND template = 'newsletter' GROUP BY status`, [id]);
  const by = Object.fromEntries(rows.map((r) => [r.status, r.n]));
  return {
    total: rows.reduce((sum, r) => sum + r.n, 0),
    sent: by.sent || 0, failed: by.failed || 0, pending: by.approved || 0, skipped: by.skipped || 0,
    enabled: sendEnabled(),
  };
}

async function selectCover({ id, photoId }) {
  if (!UUID_RE.test(photoId)) return { result: 'invalid', error: 'Choose a cover photo from this draft’s sources.' };
  return withTransaction(async (client) => {
    const q = client.query.bind(client);
    const { rows: [n] } = await q('SELECT status, body_html FROM newsletter WHERE newsletter_id = $1 FOR UPDATE', [id]);
    if (!n) return { result: 'not_found' };
    if (n.status !== 'draft') return { result: 'not_draft' };
    const photos = await eligiblePhotos(q, { ids: [photoId], newsletterId: id });
    if (!photos.length) return { result: 'invalid', error: 'That photo is no longer available for this newsletter.' };
    const token = `{photo:${photos[0].photo_id}}`;
    const matchingToken = new RegExp(`<[^>]*>|\\{photo:${photos[0].photo_id}\\}`, 'gi');
    const body = sanitizeBody(n.body_html)
      .replace(matchingToken, (match) => (match.startsWith('<') ? match : ''))
      .replace(/<p>\s*<\/p>/g, '').trim();
    const updated = `<p>${token}</p>${body ? `\n${body}` : ''}`;
    if (updated.length > LIMITS.body) return { result: 'invalid', error: 'Shorten the text before adding a cover photo.' };
    await q('UPDATE newsletter SET body_html = $2 WHERE newsletter_id = $1', [id, updated]);
    return { result: 'ok' };
  });
}

async function changeSource({ id, entryId, remove, userId, ip }) {
  if (!UUID_RE.test(entryId)) return { result: 'invalid', error: 'Choose a field entry.' };
  return withTransaction(async (client) => {
    const q = client.query.bind(client);
    const { rows: [n] } = await q('SELECT * FROM newsletter WHERE newsletter_id = $1 FOR UPDATE', [id]);
    if (!n) return { result: 'not_found' };
    if (n.status !== 'draft') return { result: 'not_draft' };
    const entryIds = (await issueSources(q, id)).map((entry) => entry.entry_id);
    const key = entryId.toLowerCase();
    if (remove ? !entryIds.includes(key) : entryIds.includes(key)) return { result: 'unchanged' };
    if (remove) {
      await q('DELETE FROM newsletter_source WHERE newsletter_id = $1 AND entry_id = $2', [id, key]);
    } else {
      const { rowCount } = await q(
        `INSERT INTO newsletter_source (newsletter_id, entry_id)
         SELECT $1, e.entry_id FROM field_entry e ${PLACE_JOINS}
         WHERE e.entry_id = $2 AND e.review_status = 'approved'
           AND e.entry_date BETWEEN $3 AND $4 AND COALESCE(p.is_public, b.is_public)`,
        [id, key, n.period_start, n.period_end]);
      if (!rowCount) return { result: 'invalid', error: 'Choose an approved entry from a public project or business in this period.' };
    }
    const body = sanitizeBody(n.body_html);
    if (/\{fig:\d+\}/.test(body)) {
      const before = await computeFigures(q, entryIds);
      const after = await computeFigures(q, remove ? entryIds.filter((entry) => entry !== key) : [...entryIds, key]);
      const oldKeys = new Map(before.map((f) => [f.n, f.key]));
      const newNumbers = new Map(after.map((f) => [f.key, f.n]));
      const updated = body.replace(/\{fig:(\d+)\}/g, (_, oldNumber) => {
        const number = newNumbers.get(oldKeys.get(Number(oldNumber)));
        return number ? `{fig:${number}}` : '';
      });
      await q('UPDATE newsletter SET body_html = $2 WHERE newsletter_id = $1', [id, updated]);
    }
    await audit(client, {
      userId, ip, action: remove ? 'newsletter_src_rm' : 'newsletter_src_add', recordId: id, details: { entry_id: key },
    });
    return { result: 'ok' };
  });
}

async function hideFromWeb({ id, reason, userId, ip }) {
  const why = String(reason || '').replace(/\s+/g, ' ').trim();
  if (!why) return { result: 'invalid', error: 'Say why it’s being hidden.' };
  if (why.length > LIMITS.reason) return { result: 'invalid', error: `Keep the reason under ${LIMITS.reason} characters.` };
  return withTransaction(async (client) => {
    const { rows: [n] } = await client.query(
      `UPDATE newsletter SET web_hidden_at = now(), web_hidden_by = $2, web_hidden_reason = $3
       WHERE newsletter_id = $1 AND web_published_at IS NOT NULL AND web_hidden_at IS NULL
       RETURNING slug`, [id, userId, why]);
    if (!n) return { result: 'not_published' };
    await audit(client, { userId, ip, action: 'newsletter_hide', recordId: id, details: { slug: n.slug, reason: why } });
    return { result: 'ok' };
  });
}

async function deleteDraft({ id, userId, ip }) {
  return withTransaction(async (client) => {
    const { rows: [n] } = await client.query(
      `DELETE FROM newsletter WHERE newsletter_id = $1 AND status = 'draft' RETURNING period_start, period_end, subject`, [id]);
    if (!n) return { result: 'not_draft' };
    await audit(client, {
      userId, ip, action: 'newsletter_delete', recordId: id,
      details: { period_start: toDay(n.period_start), period_end: toDay(n.period_end), subject: n.subject },
    });
    return { result: 'ok' };
  });
}

// ---------------------------------------------------------------------------
// Reading and rendering (admin preview and the public page use the same code)
// ---------------------------------------------------------------------------
async function allowedStories(ids) {
  if (!ids.length) return new Map();
  const { rows } = await db.query(`SELECT s.story_id, s.title, s.body FROM story s WHERE s.story_id = ANY($1::uuid[]) AND ${STORY_ALLOWED}`, [ids]);
  return new Map(rows.map((r) => [r.story_id, r]));
}

const currentQuery = (sql, params) => db.query(sql, params);
const photoStorage = () => require('./storage').createStorage();

async function loadBodyPhotos(body, storage, limit) {
  const ids = idsIn(body, 'photo');
  const rows = await eligiblePhotos(currentQuery, { ids });
  const byId = new Map(rows.map((r) => [r.photo_id, r]));
  const out = new Map();
  for (const id of ids) {
    const photo = byId.get(id);
    if (!photo) continue;
    const url = await storage.getPhotoUrl(id, 'web');
    if (url) out.set(id, photoImage(photo, url));
    if (out.size >= limit) break;
  }
  return out;
}

async function getNewsletterCover(newsletter, { storage = photoStorage() } = {}) {
  const photos = await loadBodyPhotos(sanitizeBody(newsletter.body_html), storage, 1);
  const [id, photo] = photos.entries().next().value || [];
  return publicCover(newsletter.slug, id, photo);
}

// A same-origin URL works with the existing /news image policy, even on S3.
function publicCover(slug, id, photo) {
  if (!photo) return null;
  if (!SLUG_RE.test(slug)) return photo;
  return { ...photo, url: `/admin/newsletters/public-cover/${slug}/${id}` };
}

async function readPublishedCover(slug, photoId, { storage = photoStorage() } = {}) {
  if (!SLUG_RE.test(slug) || !UUID_RE.test(photoId)) return null;
  const { rows: [issue] } = await db.query('SELECT body_html FROM v_public_newsletters WHERE slug = $1', [slug]);
  if (!issue) return null;
  const photos = await loadBodyPhotos(sanitizeBody(issue.body_html), storage, 1);
  if (!photos.has(photoId)) return null;
  return storage.getObject(require('./storage').keyFor(photoId, 'web'));
}

// Everything a page needs about one issue's content, read now.
async function loadContent(row, { storage = photoStorage() } = {}) {
  const body = sanitizeBody(row.body_html);
  const sources = await issueSources(currentQuery, row.newsletter_id);
  const [figures, stories, photos] = await Promise.all([
    computeFigures(currentQuery, sources.map((e) => e.entry_id)),
    allowedStories(idsIn(body, 'story')),
    loadBodyPhotos(body, storage, MAX_PAGE_PHOTOS),
  ]);
  const [coverId, cover] = photos.entries().next().value || [];
  return { body, sources, figures, stories, photos, coverId, cover: cover ?? null };
}

function storyBlock(s) {
  if (!s) return '';
  const paras = String(s.body).split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean).map((p) => `<p>${escText(p)}</p>`).join('');
  return `<div class="news-story"><h3>${escText(s.title)}</h3>${paras}</div>`;
}

function photoImage(photo, url) {
  const w = Number(photo.width_px) || 1024;
  const h = Number(photo.height_px) || 768;
  const scale = Math.min(1, 1024 / Math.max(w, h));
  return { url, alt: photo.alt_text || 'Photo from an SRCA project', width: Math.round(w * scale), height: Math.round(h * scale) };
}

function photoBlock(photo) {
  if (!photo) return '';
  return `<figure class="news-photo"><img src="${esc(photo.url)}" alt="${escText(photo.alt)}" `
    + `width="${photo.width}" height="${photo.height}" loading="lazy" decoding="async" style="max-width:100%;height:auto"></figure>`;
}

// Sanitize, then fill placeholders: {fig:N} -> the number (plain), a
// story or photo placeholder alone in a paragraph -> the story or photo if
// still allowed, otherwise nothing. Inline story placeholders become the
// story's title. Anything unknown disappears.
function renderBody(bodyHtml, { figures, stories, photos, coverId }) {
  const figs = new Map(figures.map((f) => [f.n, f]));
  let shownPhotos = coverId ? 1 : 0;
  const block = (kind, id) => {
    const key = id.toLowerCase();
    if (kind === 'story') return storyBlock(stories.get(key));
    if (key === coverId || shownPhotos >= MAX_PAGE_PHOTOS || !photos.has(key)) return '';
    shownPhotos += 1;
    return photoBlock(photos.get(key));
  };
  return sanitizeBody(bodyHtml)
    .replace(/\{fig:(\d+)\}/g, (m, n) => (figs.has(Number(n)) ? formatFigure(figs.get(Number(n))) : ''))
    .replace(new RegExp(`<p>\\s*\\{(story|photo):(${UUID})\\}\\s*</p>`, 'gi'), (m, kind, id) => block(kind.toLowerCase(), id))
    .replace(new RegExp(`\\{story:(${UUID})\\}`, 'gi'), (m, id) => {
      const s = stories.get(id.toLowerCase());
      return s ? `<em>${escText(s.title)}</em>` : '';
    })
    .replace(/\{[a-z]+:[^}]*\}/gi, '')
    .replace(/<p>\s*<\/p>/g, '');
}

// Admin: one issue with everything the page shows.
async function getForAdmin(id, opts = {}) {
  const { rows: [n] } = await db.query(
    `SELECT n.*, ua.full_name AS approved_by_name, uh.full_name AS hidden_by_name
     FROM newsletter n
     LEFT JOIN app_user ua ON ua.user_id = n.approved_by
     LEFT JOIN app_user uh ON uh.user_id = n.web_hidden_by
     WHERE n.newsletter_id = $1`, [id]);
  if (!n) return null;
  const storage = opts.storage || photoStorage();
  const [content, periodOptions, photoOptions, email] = await Promise.all([
    loadContent(n, { storage }),
    n.status === 'draft' ? periodEntries(currentQuery, n.period_start, n.period_end) : [],
    n.status === 'draft' ? eligiblePhotos(currentQuery, { newsletterId: id }) : [],
    emailStats(id),
  ]);
  const byId = new Map(content.sources.map((e) => [e.entry_id, e]));
  const coverChoices = await Promise.all(photoOptions.map(async (photo) => {
    const url = await storage.getPhotoUrl(photo.photo_id, 'thumb') || await storage.getPhotoUrl(photo.photo_id, 'web');
    return { id: photo.photo_id, place: byId.get(photo.entry_id)?.place_name, ...photoImage(photo, url) };
  }));
  const checklist = publicationChecklist(n, content.body, content.sources.length > 0);
  return {
    newsletter: { ...n, period_start: toDay(n.period_start), period_end: toDay(n.period_end), periodLabel: formatPeriod(n.period_start, n.period_end) },
    figures: content.figures.map((f) => ({ ...f, display: formatFigure(f), sources: f.entryIds.map((eid) => byId.get(eid)).filter(Boolean) })),
    sources: content.sources,
    sourceChoices: periodOptions.filter((e) => !byId.has(e.entry_id)).map((e) => ({ ...e, entry_date: toDay(e.entry_date) })),
    coverChoices,
    coverId: content.coverId,
    checklist,
    email,
    canPublish: Boolean(plainLine(n.subject)) && checklist.every((item) => item.met),
    previewHtml: photoBlock(content.cover) + renderBody(content.body, content),
  };
}

async function listForAdmin() {
  const { rows } = await db.query(
    `SELECT newsletter_id, period_start, period_end, subject, status, ai_generated, created_at,
            web_published_at, web_hidden_at, slug
     FROM newsletter ORDER BY period_end DESC, newsletter_id DESC`);
  return rows.map((r) => ({ ...r, periodLabel: formatPeriod(r.period_start, r.period_end) }));
}

// Public: the list and one issue, ONLY through v_public_newsletters.
async function listPublished({ storage = photoStorage() } = {}) {
  const { rows } = await db.query(
    `SELECT * FROM v_public_newsletters ORDER BY web_published_at DESC, newsletter_id DESC`);
  return Promise.all(rows.map(async (r) => ({
    ...r, periodLabel: formatPeriod(r.period_start, r.period_end), cover: await getNewsletterCover(r, { storage }),
  })));
}

async function getPublished(slug, opts = {}) {
  if (!SLUG_RE.test(slug)) return null;
  const { rows: [n] } = await db.query(`SELECT * FROM v_public_newsletters WHERE slug = $1`, [slug]);
  if (!n) return null;
  const content = await loadContent(n, opts);
  return {
    ...n,
    periodLabel: formatPeriod(n.period_start, n.period_end),
    cover: publicCover(n.slug, content.coverId, content.cover),
    html: renderBody(content.body, content),
  };
}

// Public HTML (the donor site's /news pages call these).
function renderNewsList(issues) {
  if (!issues.length) return '<p>Newsletter issues will appear here as they’re published.</p>';
  const items = issues.map((i) => `
    <article class="srca-card news-issue">
      <h3 class="srca-heading--hunter"><a href="/news/${esc(i.slug)}">${escText(i.subject)}</a></h3>
      <p>${esc(i.periodLabel)}</p>
      ${i.summary ? `<p>${escText(i.summary)}</p>` : ''}
      <p>Published <time datetime="${esc(new Date(i.web_published_at).toISOString())}">${esc(formatDay(new Date(i.web_published_at)))}</time></p>
      ${photoBlock(i.cover)}
    </article>`).join('');
  return `<div class="news-issues">${items}</div>`;
}

function renderNewsIssue(issue) {
  return `<article class="news-issue-page">
  <header class="news-intro">
    <p><a href="/news">All news</a></p>
    <p class="news-issue-date">${esc(issue.periodLabel)} · Published <time datetime="${esc(new Date(issue.web_published_at).toISOString())}">${esc(formatDay(new Date(issue.web_published_at)))}</time></p>
    <h1 class="srca-h2 srca-heading--hunter">${escText(issue.subject)}</h1>
    ${issue.summary ? `<p class="news-issue-summary">${escText(issue.summary)}</p>` : ''}
  </header>
  <section class="content-section news-issue-body" aria-label="Newsletter">
    ${photoBlock(issue.cover)}
    ${issue.html}
  </section>
</article>`;
}

module.exports = {
  // staff actions
  createDraft, saveDraft, selectCover, changeSource, approveAndPublish, hideFromWeb, deleteDraft,
  // email (after approval)
  sendIssue, sendInBackground, sendEnabled, retryFailed, emailStats, setSender, buildIssueEmail, renderIssueEmailBody,
  // reading
  getForAdmin, listForAdmin, listPublished, getPublished, getNewsletterCover, readPublishedCover,
  // rendering
  renderBody, renderNewsList, renderNewsIssue, sanitizeBody,
  // pure pieces, exported for tests
  buildNewsletterPrompt, parseAiDraft, templateDraft, computeFigures, defaultPeriod, parsePeriod, formatPeriod, slugFor,
  AI_TIMEOUT_MS, LIMITS,
};
