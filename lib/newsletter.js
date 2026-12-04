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
//      Since Dec 2026 also each business's percent of its monthly target
//      (self_sustain_target_sbd), from the same revenue entry.
//   3. The body's STRUCTURE is always built here (buildBody): intro,
//      Highlights, one <h2> per pillar, Small businesses (<h3> each, with
//      its public profile and {fig:N} figures), Stories from the field,
//      From the field (photos), Why this matters (fixed text). Empty
//      sections are left out.
//   4. The AI (lib/ai.js, feature newsletter_draft) only writes plain-text
//      slots, as JSON: subject, summary, intro, one text per pillar and one
//      per business. It gets the period, pillar and place names, figure
//      values and public business profiles (name, what it does, start
//      date, target). Never stories, people's names, photos, GPS or consent
//      data; the prompt also goes through lib/scrub.js. A slot with HTML,
//      a placeholder or a number it wasn't given is dropped and gets a
//      template sentence (that slot only).
//   5. AI down, slow (15 s cap) or not JSON -> every slot from the
//      template, same structure, ai_generated = false. Staff can Redraft
//      a draft to try the AI again (redraftDraft).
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
              m.employee_count, m.revenue_sbd, m.reporting_month, bz.self_sustain_target_sbd AS target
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
     UNION ALL   -- last, so issues made before it keep their {fig:N} numbers
     SELECT 4, business_id, name, 3, 'percent_of_target', ROUND(revenue_sbd * 100 / target), reporting_month, ARRAY[entry_id::text]
     FROM latest WHERE revenue_sbd IS NOT NULL AND target > 0
     ORDER BY grp, ord, name, sub`, [entryIds]);
  return rows.map((r, i) => ({
    n: i + 1,
    metric: r.metric,
    subject: r.name,
    month: r.month ? toDay(r.month) : null,
    value: Number(r.value),
    label: figureLabel(r),
    entryIds: r.entry_ids,
    // Pillar figures: the pillar's sort order. Business figures: business_id.
    sort: r.grp < 3 ? Number(r.ord) : null,
    businessId: r.grp >= 3 ? Number(r.ord) : null,
    key: JSON.stringify([r.metric, r.grp >= 3 ? r.ord : r.name, r.month ? toDay(r.month) : null]),
  }));
}

function figureLabel(r) {
  const month = r.month ? monthYear.format(new Date(`${toDay(r.month)}T00:00:00Z`)) : '';
  switch (r.metric) {
    case 'people_served': return `People served: ${r.name}`;
    case 'site_visits': return `Site visits: ${r.name}`;
    case 'employees': return `People employed at ${r.name} (${month})`;
    case 'percent_of_target': return `Monthly revenue as a percent of the monthly target at ${r.name} (${month})`;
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
// One structure for every issue, built here; the AI only fills prose slots.
//
//   intro <p>                                   AI slot "intro"
//   Highlights: featured places                 code
//   <h2> per pillar: people served, visits      code ({fig}) + AI slot pillars[name]
//   Small businesses: <h3> per business         code (profile + {fig}) + AI slot businesses[id]
//   Stories from the field: {story:} paragraphs code
//   From the field: {photo:} paragraphs         code
//   Why this matters                            fixed text (WHY_THIS_MATTERS)
//
// Empty sections are left out. Each AI slot that is missing or unusable
// gets a template sentence for that slot only.
// ---------------------------------------------------------------------------
const WHY_THIS_MATTERS = 'SRCA starts small businesses and hires people from the community, so they learn to hold a job '
  + 'before running a business of their own. Each business works toward a monthly revenue target that covers all its own '
  + 'costs, so it can keep going and keep people employed without ongoing support.';

// Slot length caps (characters, after whitespace is collapsed).
const SLOT_MAX = { subject: LIMITS.subject, summary: LIMITS.summary, intro: 900, pillar: 500, business: 350 };

const monthLabel = (day) => (day ? monthYear.format(new Date(`${toDay(day)}T00:00:00Z`)) : '');
const listNames = (names) => (names.length <= 1 ? names.join('')
  : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

// Everything the structure needs, from the period's data. Pure.
// businesses: profile rows { business_id, what_it_does, start_date, self_sustain_target_sbd }.
function issueStructure({ period, entries = [], figures = [], stories = [], photos = [], businesses = [] }) {
  const placeMap = new Map();
  for (const e of entries) {
    const key = `${e.place_kind}|${e.place_name}`;
    const p = placeMap.get(key) || { name: e.place_name, kind: e.place_kind, pillar: e.pillar_name, featured: false, sort: e.sort_order };
    p.featured ||= Boolean(e.feature_in_newsletter);
    placeMap.set(key, p);
  }
  const places = [...placeMap.values()].sort((a, b) => (b.featured - a.featured) || (a.sort - b.sort) || a.name.localeCompare(b.name));

  const pillarMap = new Map();
  for (const f of figures.filter((x) => x.metric === 'people_served' || x.metric === 'site_visits')) {
    const pl = pillarMap.get(f.subject) || { name: f.subject, sort: f.sort ?? 0, people: null, visits: null };
    if (f.metric === 'people_served') pl.people = f; else pl.visits = f;
    pillarMap.set(f.subject, pl);
  }
  const pillars = [...pillarMap.values()].sort((a, b) => (a.sort - b.sort) || a.name.localeCompare(b.name))
    .map((pl) => ({ ...pl, places: places.filter((p) => p.pillar === pl.name).map((p) => p.name) }));

  const profiles = new Map(businesses.map((b) => [Number(b.business_id), b]));
  const bizMap = new Map();
  for (const f of figures.filter((x) => x.businessId != null)) {
    const b = bizMap.get(f.businessId) || { id: f.businessId, name: f.subject, month: f.month, employees: null, revenue: null, percent: null };
    if (f.metric === 'employees') b.employees = f;
    else if (f.metric === 'monthly_revenue') b.revenue = f;
    else if (f.metric === 'percent_of_target') b.percent = f;
    bizMap.set(f.businessId, b);
  }
  const bizList = [...bizMap.values()].map((b) => {
    const p = profiles.get(b.id) || {};
    const target = p.self_sustain_target_sbd == null ? null : Number(p.self_sustain_target_sbd);
    return { ...b, whatItDoes: p.what_it_does || '', started: p.start_date ? toDay(p.start_date) : null, target: target > 0 ? target : null };
  }).sort((a, b) => a.name.localeCompare(b.name));

  return {
    period,
    highlights: places.filter((p) => p.featured),
    pillars,
    businesses: bizList,
    stories: stories.map((s) => s.storyId),
    photos: photos.map((p) => p.photo_id),
  };
}

// Every number the AI may write: the figures' values, business targets,
// and the years in the period, start dates and reporting months.
function allowedNumbers(st) {
  const out = new Set();
  const add = (v) => { if (v != null && Number.isFinite(Number(v))) out.add(Number(v)); };
  for (const pl of st.pillars) { add(pl.people?.value); add(pl.visits?.value); }
  for (const b of st.businesses) {
    add(b.employees?.value); add(b.revenue?.value); add(b.percent?.value); add(b.target);
    if (b.started) add(b.started.slice(0, 4));
    if (b.month) add(b.month.slice(0, 4));
  }
  add(toDay(st.period.start).slice(0, 4)); add(toDay(st.period.end).slice(0, 4));
  return out;
}

// Template sentence for each slot (the whole issue on timeout or bad JSON,
// or one slot whose AI text was dropped).
function templateSlots(st) {
  const range = formatPeriod(st.period.start, st.period.end);
  return {
    subject: plainLine(`SRCA field update, ${range}`, LIMITS.subject),
    summary: plainLine(`What SRCA’s field teams reported from ${range}: people served, site visits and small-business results, from approved field entries.`, LIMITS.summary),
    intro: `Here is what Solomon Rise and Care’s field teams reported from ${range}. Every number below comes from field entries that SRCA staff checked and approved.`,
    pillars: Object.fromEntries(st.pillars.map((pl) => [pl.name,
      pl.places.length ? `Reports this period came from ${listNames(pl.places)}.` : 'Field staff reported on this work during the period.'])),
    businesses: Object.fromEntries(st.businesses.map((b) => [String(b.id), `These figures are from ${b.name}’s latest approved monthly report.`])),
  };
}

const para = (text) => `<p>${escText(text)}</p>`;

// The body, from the structure and one text per slot. Slot texts are plain
// text and escaped here; only this function writes tags or placeholders.
function buildBody(st, slots) {
  const parts = [para(slots.intro)];
  if (st.highlights.length) {
    parts.push('<h2>Highlights</h2>', `<ul>${st.highlights.map((p) => `<li><strong>${escText(p.name)}</strong> (${escText(p.pillar)})</li>`).join('')}</ul>`);
  }
  for (const pl of st.pillars) {
    const facts = [];
    if (pl.people) facts.push(`<li><strong>People served:</strong> {fig:${pl.people.n}}</li>`);
    if (pl.visits) facts.push(`<li><strong>Site visits:</strong> {fig:${pl.visits.n}}</li>`);
    parts.push(`<h2>${escText(pl.name)}</h2>`, `<ul>${facts.join('')}</ul>`, para(slots.pillars[pl.name]));
  }
  if (st.businesses.length) {
    parts.push('<h2>Small businesses</h2>');
    for (const b of st.businesses) {
      const facts = [];
      if (b.started) facts.push(`<li><strong>Started:</strong> ${escText(monthLabel(b.started))}</li>`);
      if (b.month) facts.push(`<li><strong>Latest month reported:</strong> ${escText(monthLabel(b.month))}</li>`);
      if (b.employees) facts.push(`<li><strong>People employed:</strong> {fig:${b.employees.n}}</li>`);
      if (b.revenue) facts.push(`<li><strong>Monthly revenue:</strong> SBD {fig:${b.revenue.n}}</li>`);
      if (b.target) facts.push(`<li><strong>Monthly target to cover its costs:</strong> SBD ${escText(numberFmt.format(b.target))}</li>`);
      if (b.percent) facts.push(`<li><strong>Progress:</strong> {fig:${b.percent.n}}% of its monthly target</li>`);
      parts.push(`<h3>${escText(b.name)}</h3>`);
      if (b.whatItDoes) parts.push(para(b.whatItDoes));
      if (facts.length) parts.push(`<ul>${facts.join('')}</ul>`);
      parts.push(para(slots.businesses[String(b.id)]));
    }
  }
  if (st.stories.length) parts.push('<h2>Stories from the field</h2>', ...st.stories.map((id) => `<p>{story:${id}}</p>`));
  if (st.photos.length) parts.push('<h2>From the field</h2>', ...st.photos.map((id) => `<p>{photo:${id}}</p>`));
  parts.push('<h2>Why this matters</h2>', para(WHY_THIS_MATTERS));
  return sanitizeBody(parts.join('\n'));
}

// The whole issue from template sentences: same structure, same figures.
function templateDraft(st) {
  const slots = templateSlots(st);
  return { subject: slots.subject, summary: slots.summary, body: buildBody(st, slots) };
}

// ---------------------------------------------------------------------------
// The AI prompt. Pure: same input, same output, nothing else read.
// ---------------------------------------------------------------------------
const SYSTEM = `You write short pieces of a supporter update for Solomon Rise and Care Association (SRCA), a charity in the Solomon Islands. The page layout, headings and figures are already done; you only write the sentences. SRCA staff check and edit everything before anyone outside SRCA sees it.

Rules:
- Use only the facts given. Never invent numbers, names, events, places or quotes.
- You may only use numbers that appear in the facts. Leave numbers out if you are unsure.
- Plain text only: no HTML, no Markdown, no curly braces, no placeholders.
- Don't write dates: the page already shows the period.
- Warm, plain English.

Reply with JSON only, no other text, in exactly this shape:
{"subject": "at most 90 characters", "summary": "one or two sentences, at most 250 characters", "intro": "two or three sentences", "pillars": {"<pillar name exactly as given>": "one or two sentences"}, "businesses": {"<business id as given>": "one sentence"}}`;

// input: the issueStructure() output plus scrubNames. returns { system, prompt }
function buildNewsletterPrompt(st, { scrubNames = [] } = {}) {
  const n = (f) => numberFmt.format(f.value);
  const lines = [
    `Period: ${formatPeriod(st.period.start, st.period.end)}`,
    '',
    'Highlighted places (mention these first in the intro):',
    ...(st.highlights.length ? st.highlights.map((p) => `- ${p.name} (${p.kind}, ${p.pillar})`) : ['- none']),
    '',
    'Pillars (write "pillars" for exactly these names):',
    ...(st.pillars.length ? st.pillars.map((pl) => {
      const bits = [pl.people && `${n(pl.people)} people served`, pl.visits && `${n(pl.visits)} site visits`].filter(Boolean);
      return `- ${pl.name}: ${bits.join(', ')}${pl.places.length ? `; places: ${pl.places.join(', ')}` : ''}`;
    }) : ['- none']),
    '',
    'Small businesses (write "businesses" for exactly these ids):',
    ...(st.businesses.length ? st.businesses.map((b) => {
      const bits = [];
      if (b.whatItDoes) bits.push(`what it does: ${b.whatItDoes.replace(/[.\s]+$/, '')}`);
      if (b.started) bits.push(`started ${monthLabel(b.started)}`);
      const month = b.month ? ` in ${monthLabel(b.month)}` : '';
      if (b.employees) bits.push(`${n(b.employees)} people employed${month}`);
      if (b.revenue) bits.push(`monthly revenue SBD ${n(b.revenue)}${month}`);
      if (b.target) bits.push(`monthly target to cover its costs SBD ${numberFmt.format(b.target)}`);
      if (b.percent) bits.push(`${n(b.percent)} percent of that target`);
      return `- id ${b.id}: ${b.name}. ${bits.join('; ')}`;
    }) : ['- none']),
    '',
    `Stories from the field: ${st.stories.length ? 'some, shown separately; don’t describe them' : 'none'}`,
  ];
  return { system: SYSTEM, prompt: scrub(lines.join('\n'), { names: scrubNames }) };
}

// One AI text -> the clean text, or { reason } why it was dropped.
const NUMBER_RE = /\d[\d,]*(?:\.\d+)?/g;
function checkSlot(value, max, allowed) {
  if (typeof value !== 'string') return { reason: 'missing' };
  const text = value.replace(/\s+/g, ' ').trim();
  if (!text) return { reason: 'missing' };
  if (/[<>]/.test(text)) return { reason: 'contained HTML' };
  if (/[{}]/.test(text)) return { reason: 'contained a placeholder' };
  const bad = (text.match(NUMBER_RE) || []).find((t) => !allowed.has(Number(t.replace(/,/g, ''))));
  if (bad) return { reason: 'used a number it was not given' };
  if (text.length > max) return { reason: 'too long' };
  return { text };
}

// The AI's reply -> { slots, dropped: [{ slot, reason }] } with the template
// sentence in every dropped slot, or { invalid: reason } if it isn't JSON.
function parseAiDraft(text, st) {
  const raw = String(text || '').replace(/^\s*```(?:json)?\s*|\s*```\s*$/gi, '');
  const a = raw.indexOf('{');
  const b = raw.lastIndexOf('}');
  let data;
  try { data = a >= 0 && b > a ? JSON.parse(raw.slice(a, b + 1)) : null; } catch { data = null; }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { invalid: 'the AI reply was not valid JSON' };

  const allowed = allowedNumbers(st);
  const fallback = templateSlots(st);
  const dropped = [];
  const take = (slot, value, max, fb) => {
    const out = checkSlot(value, max, allowed);
    if (out.text) return out.text;
    dropped.push({ slot, reason: out.reason });
    return fb;
  };
  const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
  const slots = {
    subject: take('subject', data.subject, SLOT_MAX.subject, fallback.subject),
    summary: take('summary', data.summary, SLOT_MAX.summary, fallback.summary),
    intro: take('intro', data.intro, SLOT_MAX.intro, fallback.intro),
    pillars: Object.fromEntries(st.pillars.map((pl) => [pl.name,
      take(pl.name, obj(data.pillars)[pl.name], SLOT_MAX.pillar, fallback.pillars[pl.name])])),
    businesses: Object.fromEntries(st.businesses.map((bz) => [String(bz.id),
      take(bz.name, obj(data.businesses)[String(bz.id)], SLOT_MAX.business, fallback.businesses[String(bz.id)])])),
  };
  return { slots, dropped };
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
// Draft content for a period: data, structure, AI prose (or template).
// Returns { empty: true } or { subject, summary, body, aiGenerated,
// fallbackReason, templateSlots, sourceIds, counts }.
async function composeDraft(q, period, { makeAi, timeoutMs }) {
  const entries = await periodEntries(q, period.start, period.end);
  const [figures, storyRows, photos] = await Promise.all([
    computeFigures(q, entries.map((e) => e.entry_id)),
    periodStories(q, period.start, period.end),
    periodPhotos(q, period.start, period.end),
  ]);
  if (!figures.length && !storyRows.length && !photos.length) return { empty: true };
  const businessIds = [...new Set(figures.filter((f) => f.businessId != null).map((f) => f.businessId))];
  const { rows: businesses } = await q(
    `SELECT business_id, what_it_does, start_date, self_sustain_target_sbd FROM business WHERE business_id = ANY($1::int[])`, [businessIds]);
  const st = issueStructure({
    period, entries, figures, photos, businesses,
    stories: storyRows.map((s) => ({ storyId: s.story_id })),
  });
  const sourceIds = [...new Set([...figures.flatMap((f) => f.entryIds), ...storyRows.map((s) => s.entry_id), ...photos.map((p) => p.entry_id)])];

  let slots = null;
  let fallbackReason = null;
  let dropped = [];
  try {
    const { system, prompt } = buildNewsletterPrompt(st, { scrubNames: await namesToScrub(q, sourceIds) });
    const ai = makeAi(timeoutMs);
    const out = await withTimeout(ai.complete({ feature: 'newsletter_draft', system, prompt, maxTokens: 2000 }), timeoutMs);
    const parsed = parseAiDraft(out.text, st);
    if (parsed.invalid) fallbackReason = parsed.invalid;
    else ({ slots, dropped } = parsed);
  } catch (err) {
    if (!(err instanceof AiUnavailableError || err?.name === 'AiUnavailableError')) throw err;
    fallbackReason = err.timedOut ? `the AI took longer than ${AI_TIMEOUT_MS / 1000} seconds` : 'the AI service was unavailable';
  }
  const slotCount = 3 + st.pillars.length + st.businesses.length;
  // AI wrote it if it supplied at least one usable slot.
  const aiGenerated = Boolean(slots) && dropped.length < slotCount;
  if (slots && !aiGenerated) fallbackReason = 'none of the AI text could be used';
  else if (aiGenerated && dropped.length) {
    fallbackReason = `some AI text was dropped: ${dropped.map((d) => `${d.slot} (${d.reason})`).join(', ')}`.slice(0, LIMITS.reason * 2);
  }
  const use = aiGenerated ? slots : templateSlots(st);
  return {
    subject: use.subject,
    summary: use.summary,
    body: buildBody(st, use),
    aiGenerated,
    fallbackReason,
    templateSlots: aiGenerated ? dropped.map((d) => d.slot) : ['all'],
    sourceIds,
    counts: { figures: figures.length, source_entries: sourceIds.length, stories: storyRows.length, photos: photos.length },
  };
}

const draftAudit = (period, d) => ({
  period_start: period.start, period_end: period.end, ai_generated: d.aiGenerated, fallback_reason: d.fallbackReason,
  template_slots: d.templateSlots, ...d.counts,
});

// makeAi(timeoutMs) builds the AI client; tests inject a stub.
const defaultMakeAi = (timeoutMs) => createAi({ timeoutMs });

async function createDraft({ start, end, userId, ip, makeAi = defaultMakeAi, timeoutMs = AI_TIMEOUT_MS }) {
  const period = parsePeriod(start, end);
  if (period.error) return { result: 'invalid', error: period.error };
  const q = (text, params) => db.query(text, params);

  const existing = await q(`SELECT newsletter_id FROM newsletter WHERE period_start = $1 AND period_end = $2`, [period.start, period.end]);
  if (existing.rowCount) return { result: 'exists', id: existing.rows[0].newsletter_id };

  const d = await composeDraft(q, period, { makeAi, timeoutMs });
  if (d.empty) return { result: 'empty' };
  try {
    const id = await withTransaction(async (client) => {
      const { rows: [row] } = await client.query(
        `INSERT INTO newsletter (period_start, period_end, subject, summary, body_html, ai_generated)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING newsletter_id`,
        [period.start, period.end, d.subject, d.summary, d.body, d.aiGenerated]);
      await client.query(
        `INSERT INTO newsletter_source (newsletter_id, entry_id) SELECT $1, unnest($2::uuid[])`, [row.newsletter_id, d.sourceIds]);
      await audit(client, { userId, ip, action: 'newsletter_create', recordId: row.newsletter_id, details: draftAudit(period, d) });
      return row.newsletter_id;
    });
    return { result: 'ok', id, aiGenerated: d.aiGenerated, fallbackReason: d.fallbackReason };
  } catch (err) {
    if (err.code === '23505') {
      const again = await q(`SELECT newsletter_id FROM newsletter WHERE period_start = $1 AND period_end = $2`, [period.start, period.end]);
      if (again.rowCount) return { result: 'exists', id: again.rows[0].newsletter_id };
    }
    throw err;
  }
}

// Redraft: a DRAFT issue gets a new subject, summary and body for the same
// period (and that period's sources), so staff can retry the AI without
// deleting. Replaces any edits; audited as newsletter_redraft.
async function redraftDraft({ id, userId, ip, makeAi = defaultMakeAi, timeoutMs = AI_TIMEOUT_MS }) {
  const { rows: [n] } = await db.query('SELECT status, period_start, period_end FROM newsletter WHERE newsletter_id = $1', [id]);
  if (!n) return { result: 'not_found' };
  if (n.status !== 'draft') return { result: 'not_draft' };
  const period = { start: toDay(n.period_start), end: toDay(n.period_end) };
  const d = await composeDraft((text, params) => db.query(text, params), period, { makeAi, timeoutMs });
  if (d.empty) return { result: 'empty' };
  return withTransaction(async (client) => {
    const { rows: [locked] } = await client.query('SELECT status FROM newsletter WHERE newsletter_id = $1 FOR UPDATE', [id]);
    if (!locked) return { result: 'not_found' };
    if (locked.status !== 'draft') return { result: 'not_draft' };
    await client.query(
      `UPDATE newsletter SET subject = $2, summary = $3, body_html = $4, ai_generated = $5 WHERE newsletter_id = $1`,
      [id, d.subject, d.summary, d.body, d.aiGenerated]);
    await client.query('DELETE FROM newsletter_source WHERE newsletter_id = $1', [id]);
    await client.query(`INSERT INTO newsletter_source (newsletter_id, entry_id) SELECT $1, unnest($2::uuid[])`, [id, d.sourceIds]);
    await audit(client, { userId, ip, action: 'newsletter_redraft', recordId: id, details: draftAudit(period, d) });
    return { result: 'ok', aiGenerated: d.aiGenerated, fallbackReason: d.fallbackReason };
  });
}

// How the current text was drafted, from the latest create/redraft audit row.
async function draftOrigin(id) {
  const { rows: [r] } = await db.query(
    `SELECT details FROM audit_log WHERE table_name = 'newsletter' AND record_id = $1
       AND action IN ('newsletter_create', 'newsletter_redraft') ORDER BY audit_id DESC LIMIT 1`, [String(id)]);
  if (!r) return null;
  const det = r.details || {};
  return { ai: Boolean(det.ai_generated), reason: det.fallback_reason || null };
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

// coverNeeded: a linked source has a usable photo (newsletter consent,
// approved entry) but the issue shows none, so /news would go out with no
// picture although one could be used. Issues whose sources have no usable
// photo never need one: they publish as text-only cards.
function publicationChecklist(n, body, hasSource, { coverNeeded = false } = {}) {
  return [
    { label: 'Summary (1–300 characters)', met: Boolean(plainLine(n.summary)) && n.summary.trim().length <= LIMITS.summary },
    { label: 'Text that remains after formatting is cleaned up', met: hasBodyText(body) },
    { label: 'At least one source entry', met: hasSource },
    ...(coverNeeded ? [{ label: 'A cover photo (a linked source has a usable photo)', met: false, key: 'cover' }] : []),
  ];
}

// True when the issue's sources have a usable photo and its body has none.
async function coverMissing(q, id, body) {
  const sourcePhotos = await eligiblePhotos(q, { newsletterId: id });
  if (!sourcePhotos.length) return false;
  const shown = await eligiblePhotos(q, { ids: idsIn(body, 'photo') });
  return shown.length === 0;
}

async function approveAndPublish({ id, userId, ip }) {
  return withTransaction(async (client) => {
    const { rows: [n] } = await client.query(`SELECT * FROM newsletter WHERE newsletter_id = $1 FOR UPDATE`, [id]);
    if (!n) return { result: 'not_found' };
    if (n.status !== 'draft') return { result: 'not_draft' };
    const body = sanitizeBody(n.body_html);
    const q = client.query.bind(client);
    const { rowCount } = await q('SELECT 1 FROM newsletter_source WHERE newsletter_id = $1 LIMIT 1', [id]);
    const coverNeeded = await coverMissing(q, id, body);
    const checklist = publicationChecklist(n, body, rowCount > 0, { coverNeeded });
    if (!plainLine(n.subject) || checklist.some((item) => !item.met && item.key !== 'cover')) {
      return { result: 'incomplete', error: 'Save a subject and complete the publishing checklist before approving.' };
    }
    if (coverNeeded) return { result: 'incomplete', error: 'Choose a cover photo first.' };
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

function photoBlock(photo, { cover = false } = {}) {
  if (!photo) return '';
  return `<figure class="news-photo${cover ? ' news-issue-cover' : ''}"><img src="${esc(photo.url)}" alt="${escText(photo.alt)}" `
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
  const [content, periodOptions, photoOptions, email, origin] = await Promise.all([
    loadContent(n, { storage }),
    n.status === 'draft' ? periodEntries(currentQuery, n.period_start, n.period_end) : [],
    n.status === 'draft' ? eligiblePhotos(currentQuery, { newsletterId: id }) : [],
    emailStats(id),
    draftOrigin(id),
  ]);
  const byId = new Map(content.sources.map((e) => [e.entry_id, e]));
  const coverChoices = await Promise.all(photoOptions.map(async (photo) => {
    const url = await storage.getPhotoUrl(photo.photo_id, 'thumb') || await storage.getPhotoUrl(photo.photo_id, 'web');
    return { id: photo.photo_id, place: byId.get(photo.entry_id)?.place_name, ...photoImage(photo, url) };
  }));
  // The same rule approveAndPublish enforces (coverMissing): photoOptions
  // are the sources' usable photos, listed for drafts only.
  const coverNeeded = photoOptions.length > 0
    && !(await eligiblePhotos(currentQuery, { ids: idsIn(content.body, 'photo') })).length;
  const checklist = publicationChecklist(n, content.body, content.sources.length > 0, { coverNeeded });
  return {
    newsletter: { ...n, period_start: toDay(n.period_start), period_end: toDay(n.period_end), periodLabel: formatPeriod(n.period_start, n.period_end) },
    figures: content.figures.map((f) => ({ ...f, display: formatFigure(f), sources: f.entryIds.map((eid) => byId.get(eid)).filter(Boolean) })),
    sources: content.sources,
    sourceChoices: periodOptions.filter((e) => !byId.has(e.entry_id)).map((e) => ({ ...e, entry_date: toDay(e.entry_date) })),
    coverChoices,
    coverId: content.coverId,
    checklist,
    email,
    origin,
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
  const { rows: [latest, ...older] } = await db.query(
    `SELECT * FROM v_public_newsletters ORDER BY web_published_at DESC, newsletter_id DESC`);
  if (!latest) return [];
  return Promise.all([
    publishedIssue(latest, { storage }),
    ...older.map(async (row) => ({
      ...row, periodLabel: formatPeriod(row.period_start, row.period_end), cover: await getNewsletterCover(row, { storage }),
    })),
  ]);
}

async function getPublished(slug, opts = {}) {
  if (!SLUG_RE.test(slug)) return null;
  const { rows: [n] } = await db.query(`SELECT * FROM v_public_newsletters WHERE slug = $1`, [slug]);
  return n ? publishedIssue(n, opts) : null;
}

async function publishedIssue(row, opts) {
  const content = await loadContent(row, opts);
  return {
    ...row,
    periodLabel: formatPeriod(row.period_start, row.period_end),
    cover: publicCover(row.slug, content.coverId, content.cover),
    html: renderBody(content.body, content),
  };
}

function renderPublicationDate(timestamp) {
  const date = new Date(timestamp);
  return `<time datetime="${esc(date.toISOString())}">${esc(formatDay(date))}</time>`;
}

// Public HTML (the donor site's /news pages call these).
// /news: the newest issue in full, in its own card, then every older issue
// as a card (cover, date, title, summary) linking to its own page. Older
// issues are always visible, not tucked behind a toggle, so a visitor can
// see at a glance what else has been published. Styles: the news section of
// donor-site/public/styles.css (Ash's tokens only).
function renderNewsList([latest, ...older], { afterLatest = '' } = {}) {
  if (!latest) return '<p>Newsletter issues will appear here as they’re published.</p>' + afterLatest;
  // An issue with no usable photo gets a text-only card, never a stand-in
  // photo that has nothing to do with it.
  const cards = older.map((i) => {
    const { cover } = i;
    return `
      <li class="news-past-card${cover ? '' : ' news-past-card--text'}">
        ${cover ? `<img class="news-past-cover" src="${esc(cover.url)}" alt="" width="${cover.width}" height="${cover.height}" loading="lazy" decoding="async">` : ''}
        <div class="news-past-copy">
          <p class="news-past-date">Published ${renderPublicationDate(i.web_published_at)}</p>
          <h4 class="news-past-title"><a href="/news/${esc(i.slug)}">${escText(i.subject)}</a></h4>
          ${i.summary ? `<p class="news-past-summary">${escText(i.summary)}</p>` : ''}
        </div>
      </li>`;
  }).join('');
  return renderNewsIssue(latest, { inline: true, afterBody: afterLatest }) + (cards ? `
    <section class="news-past" aria-labelledby="news-past-title">
      <h3 class="srca-h3 srca-heading--hunter" id="news-past-title">Past issues</h3>
      <ul class="news-past-list">${cards}
      </ul>
    </section>` : '');
}

// Cover across the top, then the words in one readable column (no float,
// so the text never wraps half beside and half under the photo). No usable
// cover: no image at all, and the text starts at the top.
function renderIssueLayout(cover, content) {
  return `<div class="news-issue-layout">
    ${photoBlock(cover, { cover: true })}
    <div class="news-issue-copy">${content}</div>
  </div>`;
}

function renderNewsIssue(issue, { inline = false, afterBody = '' } = {}) {
  const heading = inline ? 'h3' : 'h1';
  const body = inline ? issue.html.replace(/<(\/?)(h2|h3)>/g, (_tag, close, level) => `<${close}${level === 'h2' ? 'h4' : 'h5'}>`) : issue.html;
  return `<article class="news-issue-page${inline ? ' news-issue-inline' : ''}" aria-labelledby="news-issue-title">
  ${inline ? '' : '<p class="news-issue-back"><a href="/news">All news</a></p>'}
  ${renderIssueLayout(issue.cover, `
    <header>
      ${inline ? '<p class="news-issue-label">Latest issue</p>' : ''}
      <p class="news-issue-date">Published ${renderPublicationDate(issue.web_published_at)}</p>
      <${heading} class="srca-h2 srca-heading--hunter" id="news-issue-title">${escText(issue.subject)}</${heading}>
      ${issue.summary ? `<p class="news-issue-summary">${escText(issue.summary)}</p>` : ''}
    </header>
    <section class="news-issue-body" aria-label="Newsletter">
      ${body}
    </section>
    ${inline ? afterBody : `<div class="news-issue-subscribe">
      <a class="srca-button srca-button--secondary" href="/news?subscribe=1#newsletter-signup">Subscribe to Newsletter</a>
    </div>`}`)}
</article>`;
}

module.exports = {
  // staff actions
  createDraft, redraftDraft, saveDraft, selectCover, changeSource, approveAndPublish, hideFromWeb, deleteDraft,
  // email (after approval)
  sendIssue, sendInBackground, sendEnabled, retryFailed, emailStats, setSender, buildIssueEmail, renderIssueEmailBody,
  // reading
  getForAdmin, listForAdmin, listPublished, getPublished, getNewsletterCover, readPublishedCover,
  // rendering
  renderBody, renderNewsList, renderNewsIssue, sanitizeBody,
  // pure pieces, exported for tests
  buildNewsletterPrompt, parseAiDraft, templateDraft, templateSlots, buildBody, issueStructure, allowedNumbers, computeFigures, defaultPeriod, parsePeriod, formatPeriod, slugFor,
  AI_TIMEOUT_MS, LIMITS, WHY_THIS_MATTERS,
};
