// Newsletter / donor update -> public /news (lib/newsletter.js,
// routes/admin-newsletter.js, the /news routes in donor-site/app.js).
//
// Checks: figures equal the data and each has a source entry (pending and
// rejected entries never count); exactly what the AI is sent, and what it
// never is; AI down, slow or misbehaving -> template draft; who may
// approve, publish and hide; CSRF and same-origin; /news shows only
// published, unhidden issues; withdrawing a consent drops that story or
// photo from a published issue; HTML is sanitized; migration 001 adds
// exactly what srca-website-schema.sql has.
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { describeDb } from './helpers/db.js';
import app from '../app.js';
import poolModule from '../db/pool.js';
import staffSession from './helpers/staff-session.js';
import storageModule from '../lib/storage.js';
import newsletter from '../lib/newsletter.js';
import aiModule from '../lib/ai.js';

const { pool, query } = poolModule;
const { createStaffSession } = staffSession;
const { createStorage, keyFor } = storageModule;
const { AiUnavailableError, createAi } = aiModule;
const SECRET = process.env.SESSION_SECRET;
const HOST = 'news.test';
const ORIGIN = `http://${HOST}`;
const uuid = () => crypto.randomUUID();

// A period no other test file uses, so the figures are exactly ours.
const START = '2025-03-01';
const END = '2025-03-14';
const SLUG = `${START}-to-${END}`;

// ---------------------------------------------------------------------------
// Pure: the structure, the prompt and the AI's JSON
// ---------------------------------------------------------------------------
const PERIOD = { start: '2025-03-01', end: '2025-03-14' };
const STORY = '0b9a7c1e-1111-4222-8333-944455556666';
const PHOTO = '1c2d3e4f-1111-4222-8333-944455556666';
const FIGS = [
  { n: 1, metric: 'people_served', subject: 'Education', value: 15, sort: 1 },
  { n: 2, metric: 'people_served', subject: 'Job Creation', value: 7, sort: 3 },
  { n: 3, metric: 'site_visits', subject: 'Education', value: 1, sort: 1 },
  { n: 4, metric: 'employees', subject: 'Test Bakery', value: 4, month: '2025-03-01', businessId: 1 },
  { n: 5, metric: 'monthly_revenue', subject: 'Test Bakery', value: 2000, month: '2025-03-01', businessId: 1 },
  { n: 6, metric: 'percent_of_target', subject: 'Test Bakery', value: 40, month: '2025-03-01', businessId: 1 },
];
const FULL = {
  period: PERIOD,
  figures: FIGS,
  entries: [
    { place_kind: 'project', place_name: 'Test School Literacy', pillar_name: 'Education', sort_order: 1, feature_in_newsletter: true },
    { place_kind: 'project', place_name: 'Mere Kaku Garden', pillar_name: 'Job Creation', sort_order: 3, feature_in_newsletter: false },
    { place_kind: 'business', place_name: 'Test Bakery', pillar_name: 'Job Creation', sort_order: 3, feature_in_newsletter: false },
  ],
  businesses: [{ business_id: 1, what_it_does: 'Bakes bread for market stalls.', start_date: '2024-03-01', self_sustain_target_sbd: '5000.00' }],
  stories: [{ storyId: STORY }],
  photos: [{ photo_id: PHOTO }],
};
const headings = (html) => [...html.matchAll(/<(h2|h3)>([^<]*)<\/\1>/g)].map((m) => `${m[1]} ${m[2]}`);

it('every issue has one structure, in a fixed order: intro, Highlights, pillars, Small businesses, stories, photos, Why this matters', () => {
  const st = newsletter.issueStructure(FULL);
  const { body } = newsletter.templateDraft(st);
  expect(body.startsWith('<p>Here is what Solomon Rise and Care')).toBe(true);
  expect(headings(body)).toEqual(['h2 Highlights', 'h2 Education', 'h2 Job Creation', 'h2 Small businesses', 'h3 Test Bakery',
    'h2 Stories from the field', 'h2 From the field', 'h2 Why this matters']);
  // Business block: profile, figures as {fig:N}, the target from its profile, the computed percent.
  const bakery = body.slice(body.indexOf('<h3>Test Bakery</h3>'), body.indexOf('<h2>Stories'));
  expect(bakery).toContain('<p>Bakes bread for market stalls.</p>');
  expect(bakery).toContain('<li><strong>Started:</strong> March 2024</li>');
  expect(bakery).toContain('<li><strong>People employed:</strong> {fig:4}</li>');
  expect(bakery).toContain('<li><strong>Monthly revenue:</strong> SBD {fig:5}</li>');
  expect(bakery).toContain('<li><strong>Monthly target to cover its costs:</strong> SBD 5,000</li>');
  expect(bakery).toContain('<li><strong>Progress:</strong> {fig:6}% of its monthly target</li>');
  expect(body).toContain(`<p>{story:${STORY}}</p>`);
  expect(body).toContain(`<p>{photo:${PHOTO}}</p>`);
  expect(body.endsWith(`<p>${newsletter.WHY_THIS_MATTERS.replace(/’/g, '’')}</p>`)).toBe(true);
  for (let n = 1; n <= 6; n += 1) expect(body).toContain(`{fig:${n}}`);
});

it('empty sections are left out (partial data), and a business with no target gets no target or percent line', () => {
  const st = newsletter.issueStructure({
    period: PERIOD,
    figures: [{ n: 1, metric: 'employees', subject: 'Test Bakery', value: 4, month: '2025-03-01', businessId: 1 }],
    businesses: [{ business_id: 1, what_it_does: null, start_date: null, self_sustain_target_sbd: null }],
  });
  const { body } = newsletter.templateDraft(st);
  expect(headings(body)).toEqual(['h2 Small businesses', 'h3 Test Bakery', 'h2 Why this matters']);
  expect(body.slice(body.indexOf('<h3>'), body.indexOf('<h2>Why'))).not.toMatch(/target|Started/);
  const storiesOnly = newsletter.templateDraft(newsletter.issueStructure({ period: PERIOD, stories: [{ storyId: STORY }] })).body;
  expect(headings(storiesOnly)).toEqual(['h2 Stories from the field', 'h2 Why this matters']);
});

it('buildNewsletterPrompt sends the period, places, figure values and public business profiles; asks for JSON; scrubs names', () => {
  const st = newsletter.issueStructure(FULL);
  const { system, prompt } = newsletter.buildNewsletterPrompt(st, { scrubNames: ['Mere Kaku'] });
  expect(prompt).toBe([
    `Period: ${newsletter.formatPeriod('2025-03-01', '2025-03-14')}`,
    '',
    'Highlighted places (mention these first in the intro):',
    '- Test School Literacy (project, Education)',
    '',
    'Pillars (write "pillars" for exactly these names):',
    '- Education: 15 people served, 1 site visits; places: Test School Literacy',
    '- Job Creation: 7 people served; places: [name] Garden, Test Bakery',
    '',
    'Small businesses (write "businesses" for exactly these ids):',
    '- id 1: Test Bakery. what it does: Bakes bread for market stalls; started March 2024; 4 people employed in March 2025; '
      + 'monthly revenue SBD 2,000 in March 2025; monthly target to cover its costs SBD 5,000; 40 percent of that target',
    '',
    'Stories from the field: some, shown separately; don’t describe them',
  ].join('\n'));
  expect(prompt).not.toContain(STORY);
  expect(prompt).not.toContain(PHOTO);
  expect(system).toMatch(/Reply with JSON only/);
  expect(system).toMatch(/Never invent numbers/);
  expect(system).toMatch(/no HTML/);
});

it('parseAiDraft: not JSON -> invalid; each slot with HTML, a placeholder or a number it was not given falls back alone', () => {
  const st = newsletter.issueStructure(FULL);
  const tpl = newsletter.templateSlots(st);
  expect(newsletter.parseAiDraft('SUBJECT: Hi\nBODY:\n<p>Hello</p>', st)).toEqual({ invalid: 'the AI reply was not valid JSON' });
  const reply = '```json\n' + JSON.stringify({
    subject: 'Bread, books and 40 percent',
    summary: 'A good fortnight.',
    intro: 'We reached 999 people.',                          // invented number
    pillars: { Education: 'Readers <b>grew</b>.', 'Job Creation': 'See {fig:2} jobs.', Health: 'Not a pillar here.' },
    businesses: { 1: 'Test Bakery now earns 2,000 a month, 40 percent of its 5,000 target.' },
  }) + '\n```';
  const { slots, dropped } = newsletter.parseAiDraft(reply, st);
  expect(slots.subject).toBe('Bread, books and 40 percent');
  expect(slots.summary).toBe('A good fortnight.');
  expect(slots.intro).toBe(tpl.intro);
  expect(slots.pillars).toEqual({ Education: tpl.pillars.Education, 'Job Creation': tpl.pillars['Job Creation'] });
  expect(slots.businesses['1']).toBe('Test Bakery now earns 2,000 a month, 40 percent of its 5,000 target.');
  expect(dropped).toEqual([
    { slot: 'intro', reason: 'used a number it was not given' },
    { slot: 'Education', reason: 'contained HTML' },
    { slot: 'Job Creation', reason: 'contained a placeholder' },
  ]);
  // The kept text is escaped into the fixed structure; nothing the AI wrote becomes a tag.
  const body = newsletter.buildBody(st, { ...slots, businesses: { 1: 'Tom & Jerry’s "bakery"' } });
  expect(body).toContain('<p>Tom &amp; Jerry’s "bakery"</p>');
  expect(headings(body)).toEqual(headings(newsletter.templateDraft(st).body));
});

it('sanitizeBody keeps only the allowlist: no script, no img, no event handlers, https or relative links only', () => {
  const dirty = '<h2 onclick="x()">Hi</h2><script>alert(1)</script><img src=x onerror=alert(2)>'
    + '<p><a href="javascript:alert(3)">a</a><a href="http://x.org">b</a><a href="//x.org">c</a>'
    + '<a href="https://srca.org/x">d</a><a href="/news">e</a><span style="color:red">f</span></p><iframe src="https://x.org"></iframe>';
  expect(newsletter.sanitizeBody(dirty)).toBe(
    '<h2>Hi</h2><p><a>a</a><a>b</a><a>c</a><a href="https://srca.org/x">d</a><a href="/news">e</a>f</p>');
});

it('renders the full latest issue in its own card, then past issues as cards', () => {
  const latest = {
    slug: '2025-03-15-to-2025-03-28',
    subject: 'Latest & greatest',
    summary: 'A short summary.',
    periodLabel: '15–28 March 2025',
    web_published_at: '2025-03-28T01:00:00Z',
    cover: { url: '/photo.webp', alt: 'Students in a library', width: 640, height: 480 },
    html: '<h2>Education</h2><p>A new shelf of books.</p>',
  };
  const older = { ...latest, slug: SLUG, subject: 'Past issue', web_published_at: '2025-02-28T01:00:00Z', html: '<p>Archived text.</p>' };
  const signup = '<details id="newsletter-signup"></details>';
  const html = newsletter.renderNewsList([latest, older], { afterLatest: signup });
  expect(html).toContain('>Latest &amp; greatest</h3>');
  expect(html).toContain('<p class="news-issue-date">Published <time datetime="2025-03-28T01:00:00.000Z">28 March 2025</time></p>');
  expect(html).not.toContain(latest.periodLabel);
  expect(html).toContain('<h4>Education</h4><p>A new shelf of books.</p>');
  expect(html).toContain('src="/photo.webp" alt="Students in a library"');
  expect(html).not.toContain('/donor-assets/photos/impact-map-water-tank.webp');
  expect(html).toMatch(/<figure class="news-photo news-issue-cover">[\s\S]*?<\/figure>\s*<div class="news-issue-copy">/);
  expect(html).not.toContain(`href="/news/${latest.slug}"`);
  expect(html).toContain('<p class="news-issue-label">Latest issue</p>');
  // Past issues: always visible (no toggle), one card each with cover, date, title link and summary.
  expect(html).not.toContain('<details class="news-issues">');
  expect(html).toMatch(/<section class="news-past" aria-labelledby="news-past-title">\s*<h3 class="srca-h3 srca-heading--hunter" id="news-past-title">Past issues<\/h3>/);
  expect(html).toContain(`<h4 class="news-past-title"><a href="/news/${SLUG}">Past issue</a></h4>`);
  expect(html).toContain('<p class="news-past-date">Published <time datetime="2025-02-28T01:00:00.000Z">28 February 2025</time></p>');
  expect(html).toContain('<p class="news-past-summary">A short summary.</p>');
  expect(html).toMatch(/<img class="news-past-cover" src="\/photo\.webp" alt=""/);
  expect(html.indexOf('A new shelf of books.')).toBeLessThan(html.indexOf(signup));
  // The signup sits inside the latest issue's text column, after its body.
  expect(html).toMatch(/A new shelf of books\.<\/p>\s*<\/section>\s*<details id="newsletter-signup"><\/details>\s*<\/div>\s*<\/div>/);
  expect(html.indexOf(signup)).toBeLessThan(html.indexOf('Past issues'));
  expect(html).not.toContain('Archived text.');
  // No older issues: no empty archive section.
  expect(newsletter.renderNewsList([latest])).not.toContain('news-past');
  // No usable cover: a text-only card, never a stand-in photo.
  const textOnly = newsletter.renderNewsList([latest, { ...older, cover: null }]);
  expect(textOnly).toContain('<li class="news-past-card news-past-card--text">');
  expect(textOnly).not.toContain('news-past-cover');
  expect(textOnly).not.toContain('impact-map-water-tank');
  expect(newsletter.renderNewsList([])).toContain('Newsletter issues will appear here');
  // No usable cover: no image at all; the text starts the issue.
  const withoutCover = newsletter.renderNewsIssue({ ...latest, cover: null });
  expect(withoutCover).toContain('>Latest &amp; greatest</h1>');
  expect(withoutCover).not.toContain('<figure');
  expect(withoutCover).not.toContain('<img');
  expect(withoutCover).toMatch(/<div class="news-issue-layout">\s*<div class="news-issue-copy">/);
  const latestWithoutCover = newsletter.renderNewsList([{ ...latest, cover: null }]);
  expect(latestWithoutCover).not.toContain('<img');
  expect(latestWithoutCover).toMatch(/<div class="news-issue-layout">\s*<div class="news-issue-copy">\s*<header>\s*<p class="news-issue-label">Latest issue<\/p>/);
});

// ---------------------------------------------------------------------------
// With the database
// ---------------------------------------------------------------------------
describeDb('newsletter', () => {
  let ids, cookies, csrf;
  const E = {};          // entry ids
  const C = {};          // consent ids
  const S = {};          // story ids
  const P = {};          // photo ids
  const storage = createStorage();

  const get = (p, who = 'editor') => request(app).get(p).set('Host', HOST).set('Cookie', cookies[who]);
  const pub = (p) => request(app).get(p).set('Host', HOST);
  const post = (p, form = {}, who = 'editor', { token = true, origin = ORIGIN } = {}) => {
    const r = request(app).post(p).set('Host', HOST).set('Cookie', cookies[who]).type('form');
    if (origin) r.set('Origin', origin);
    return r.send(token ? { _csrf: csrf[who], ...form } : form);
  };
  const audits = async (action, id) => (await query(
    `SELECT user_id, details FROM audit_log WHERE action = $1 AND record_id = $2 ORDER BY audit_id`, [action, String(id)])).rows;
  const entry = async (o) => {
    const id = uuid();
    await query(
      `INSERT INTO field_entry (entry_id, project_id, business_id, entry_type, entry_date, people_served, latitude, longitude,
                                recorded_by, recorded_at, review_status, feature_in_newsletter)
       VALUES ($1, $2, $3, $4, $5, $6, -9.433, 159.95, $7, now(), $8, $9)`,
      [id, o.project ?? null, o.business ?? null, o.type, o.date, o.people ?? null, ids.agent, o.status || 'approved', Boolean(o.featured)]);
    if (o.metrics) {
      await query(`INSERT INTO business_metric (entry_id, reporting_month, employee_count, revenue_sbd) VALUES ($1, $2, $3, $4)`,
        [id, o.metrics.month, o.metrics.employees, o.metrics.revenue]);
    }
    return id;
  };
  const consent = async (name, newsletterOk) => {
    const id = uuid();
    await query(`INSERT INTO consent_record (consent_id, person_name, method, allow_website, allow_newsletter, given_at, recorded_by)
                 VALUES ($1, $2, 'verbal', true, $3, now(), $4)`, [id, name, newsletterOk, ids.agent]);
    return id;
  };
  const photo = async (entryId, { people = false, consents = [], alt }) => {
    const id = uuid();
    await query(`INSERT INTO photo (photo_id, entry_id, s3_key, has_people, alt_text, width_px, height_px, upload_status)
                 VALUES ($1, $2, $3, $4, $5, 1600, 1200, 'uploaded')`, [id, entryId, keyFor(id, 'original'), people, alt]);
    for (const c of consents) await query(`INSERT INTO photo_consent (photo_id, consent_id) VALUES ($1, $2)`, [id, c]);
    for (const s of ['original', 'web', 'thumb']) await storage.putObject(keyFor(id, s), Buffer.from(`fake ${s}`));
    return id;
  };
  const story = async (entryId, { title, body, status = 'published', consents = [] }) => {
    const id = uuid();
    await query(`INSERT INTO story (story_id, entry_id, title, body, status) VALUES ($1, $2, $3, $4, $5)`, [id, entryId, title, body, status]);
    for (const c of consents) await query(`INSERT INTO story_consent (story_id, consent_id) VALUES ($1, $2)`, [id, c]);
    return id;
  };

  beforeAll(async () => {
    await query(`INSERT INTO app_user (email, full_name, role) VALUES
                   ('viewer@example.org', 'Test Viewer', 'viewer'), ('admin@example.org', 'Test Admin', 'admin')
                 ON CONFLICT (email) DO NOTHING`);
    ids = (await query(
      `SELECT (SELECT project_id FROM project WHERE slug='test-school-literacy') AS school,
              (SELECT project_id FROM project WHERE slug='test-market-vendors') AS market,
              (SELECT business_id FROM business WHERE slug='test-bakery') AS bakery,
              (SELECT user_id FROM app_user WHERE email='agent@example.org') AS agent,
              (SELECT user_id FROM app_user WHERE email='editor@example.org') AS editor,
              (SELECT user_id FROM app_user WHERE email='viewer@example.org') AS viewer,
              (SELECT user_id FROM app_user WHERE email='admin@example.org') AS admin`)).rows[0];
    const mk = (id, role) => createStaffSession(pool, { id, role }, SECRET);
    const made = { editor: await mk(ids.editor, 'editor'), admin: await mk(ids.admin, 'admin'), viewer: await mk(ids.viewer, 'viewer') };
    cookies = Object.fromEntries(Object.entries(made).map(([k, v]) => [k, v.cookie]));
    csrf = Object.fromEntries(Object.entries(made).map(([k, v]) => [k, v.csrf]));

    // Approved entries in the period...
    E.schoolVisit = await entry({ project: ids.school, type: 'visit', date: '2025-03-02', people: 10, featured: true });
    E.schoolServed = await entry({ project: ids.school, type: 'people_served', date: '2025-03-05', people: 5 });
    E.marketVisit = await entry({ project: ids.market, type: 'visit', date: '2025-03-03', people: 7 });
    await query(`UPDATE business SET what_it_does = 'Bakes bread for market stalls.', start_date = '2024-03-01',
                   self_sustain_target_sbd = 5000 WHERE business_id = $1`, [ids.bakery]);
    E.bakeryFeb = await entry({ business: ids.bakery, type: 'business_metrics', date: '2025-03-04', metrics: { month: '2025-02-01', employees: 3, revenue: 1500 } });
    E.bakeryMar = await entry({ business: ids.bakery, type: 'business_metrics', date: '2025-03-10', metrics: { month: '2025-03-01', employees: 4, revenue: 2000 } });
    // ...and ones that must never count.
    E.pending = await entry({ project: ids.school, type: 'visit', date: '2025-03-06', people: 100, status: 'pending' });
    E.rejected = await entry({ project: ids.school, type: 'visit', date: '2025-03-07', people: 1000, status: 'rejected' });
    E.outside = await entry({ project: ids.school, type: 'visit', date: '2025-03-20', people: 50 });

    C.yes = await consent('Mere Kaku', true);
    C.no = await consent('John Tobo', false);
    S.ok = await story(E.schoolVisit, { title: 'Mere’s reading corner', body: 'Mere Kaku now reads to six children every afternoon.', consents: [C.yes] });
    S.noConsent = await story(E.schoolVisit, { title: 'John’s new shelf', body: 'John Tobo built a shelf.', consents: [C.no] });
    S.draft = await story(E.schoolVisit, { title: 'Unfinished story', body: 'Not yet.', status: 'draft' });
    P.plain = await photo(E.schoolVisit, { alt: 'Books on the new shelf' });
    P.consented = await photo(E.marketVisit, { people: true, consents: [C.yes], alt: 'A reader at the market library' });
    P.notForNewsletter = await photo(E.schoolServed, { people: true, consents: [C.yes, C.no], alt: 'Not for the newsletter' });
    P.pendingEntry = await photo(E.pending, { alt: 'Pending entry photo' });
  });

  // Each test starts with no issue for the test period, even if one before it failed.
  const clearIssues = () => query(`DELETE FROM newsletter WHERE period_start >= '2025-01-01' AND period_end <= '2025-12-31'`);
  beforeEach(clearIssues);
  afterAll(async () => {
    await clearIssues();
    await query(`UPDATE business SET what_it_does = NULL, start_date = NULL, self_sustain_target_sbd = NULL WHERE business_id = $1`, [ids.bakery]);
  });

  // An AI stub that records what it was sent.
  const AI_JSON = JSON.stringify({
    subject: 'Reading and business news', summary: 'A good fortnight.', intro: 'Readers and bakers had a busy fortnight.',
    pillars: { Education: 'More children came to read.', 'Job Creation': 'Market vendors kept trading.' },
  });
  const recorder = (text = AI_JSON) => {
    const calls = [];
    return { calls, makeAi: () => ({ complete: async (req) => { calls.push(req); return { text }; } }) };
  };

  it('figures equal the data, each has at least one source entry, and pending, rejected and out-of-period entries never count', async () => {
    const rec = recorder();
    const out = await newsletter.createDraft({ start: START, end: END, userId: ids.editor, makeAi: rec.makeAi });
    expect(out).toMatchObject({ result: 'ok', aiGenerated: true });
    const { figures } = await newsletter.getForAdmin(out.id);
    expect(figures.map((f) => [f.n, f.label, f.value])).toEqual([
      [1, 'People served: Education', 15],
      [2, 'People served: Job Creation', 7],
      [3, 'Site visits: Education', 1],
      [4, 'Site visits: Job Creation', 1],
      [5, 'People employed at Test Bakery (March 2025)', 4],
      [6, 'Monthly revenue in SBD at Test Bakery (March 2025)', 2000],
      [7, 'Monthly revenue as a percent of the monthly target at Test Bakery (March 2025)', 40],
    ]);
    // Percent of target: computed in SQL (2000 / 5000), from the same approved revenue entry.
    expect(figures[6].entryIds).toEqual([E.bakeryMar]);
    expect(figures[6].sources.map((e) => e.entry_id)).toEqual([E.bakeryMar]);
    for (const f of figures) expect(f.sources.length).toBeGreaterThan(0);
    expect(figures[0].entryIds.sort()).toEqual([E.schoolVisit, E.schoolServed].sort());
    expect(figures[5].entryIds).toEqual([E.bakeryMar]);
    const never = [E.pending, E.rejected, E.outside, E.bakeryFeb];
    for (const f of figures) for (const id of never) expect(f.entryIds).not.toContain(id);

    // newsletter_source: what the issue draws on, nothing it doesn't.
    const sources = (await query(`SELECT entry_id FROM newsletter_source WHERE newsletter_id = $1`, [out.id])).rows.map((r) => r.entry_id);
    expect(sources.sort()).toEqual([E.schoolVisit, E.schoolServed, E.marketVisit, E.bakeryMar].sort());
    expect(await audits('newsletter_create', out.id)).toMatchObject([{ user_id: ids.editor, details: { ai_generated: true, figures: 7 } }]);

    // The admin page links every figure to its entries.
    const page = await get(`/admin/newsletters/${out.id}`);
    expect(page.status).toBe(200);
    for (const id of [E.schoolVisit, E.schoolServed, E.marketVisit, E.bakeryMar]) expect(page.text).toContain(`href="/admin/review/${id}"`);
    for (const id of never) expect(page.text).not.toContain(`href="/admin/review/${id}"`);
    expect(page.text).toContain(`value="${E.bakeryFeb}"`); // approved and available as an additional source

    // What the AI was sent: figure values and public business data; never
    // names, stories (not even their ids), photo ids, GPS or consent data.
    expect(rec.calls).toHaveLength(1);
    expect(rec.calls[0].feature).toBe('newsletter_draft');
    const sent = `${rec.calls[0].system}\n${rec.calls[0].prompt}`;
    expect(sent).toContain('- Education: 15 people served, 1 site visits; places: Test School Literacy');
    expect(sent).toContain('Test Bakery. what it does: Bakes bread for market stalls; started March 2024');
    expect(sent).toContain('- Test School Literacy (project, Education)');
    for (const bad of ['Mere', 'Kaku', 'John', 'Tobo', 'Test Field Agent', 'reading corner', 'six children', 'shelf', S.ok,
      P.plain, P.consented, P.notForNewsletter, S.noConsent, S.draft, C.yes, C.no, '-9.43', '159.95', 'verbal', E.schoolVisit]) {
      expect(sent).not.toContain(bad);
    }

    // Every figure is in the fixed structure, plus the allowed story and
    // photos, never the others; the AI's sentences sit in their slots.
    const body = (await query(`SELECT body_html FROM newsletter WHERE newsletter_id = $1`, [out.id])).rows[0].body_html;
    for (let n = 1; n <= 7; n += 1) expect(body).toContain(`{fig:${n}}`);
    expect(body).toMatch(/^<p>Readers and bakers had a busy fortnight\.<\/p>/);
    expect(body).toContain('<h2>Education</h2>\n<ul><li><strong>People served:</strong> {fig:1}</li><li><strong>Site visits:</strong> {fig:3}</li></ul>\n<p>More children came to read.</p>');
    expect(page.text).toContain('Drafted by AI. Some parts are from the template because: some AI text was dropped: Test Bakery (missing)');
    expect(body).toContain(`{story:${S.ok}}`);
    expect(body).toContain(`{photo:${P.plain}}`);
    expect(body).toContain(`{photo:${P.consented}}`);
    for (const id of [S.noConsent, S.draft, P.notForNewsletter, P.pendingEntry]) expect(body).not.toContain(id);
    await newsletter.deleteDraft({ id: out.id, userId: ids.editor });
  });

  it.each([
    ['summary', 'Summary', async (id) => query('UPDATE newsletter SET summary = $2 WHERE newsletter_id = $1', [id, '   '])],
    ['body text', 'Text that remains', async (id) => query('UPDATE newsletter SET body_html = $2 WHERE newsletter_id = $1',
      [id, `<script>Hidden text</script><p>&nbsp;&#8203;</p><p>{photo:${P.plain}}</p>`])],
    ['source', 'At least one source', async (id) => query('DELETE FROM newsletter_source WHERE newsletter_id = $1', [id])],
  ])('blocks publication without %s in the form and on the server', async (_, label, makeIncomplete) => {
    const { id } = await newsletter.createDraft({ start: START, end: END, userId: ids.editor, makeAi: recorder().makeAi });
    const url = `/admin/newsletters/${id}`;
    await makeIncomplete(id);
    const page = await get(url);
    expect(page.status).toBe(200);
    const form = page.text.match(new RegExp(`<form[^>]*action="${url}/publish"[^>]*>([\\s\\S]*?)</form>`))[1];
    expect(form).toMatch(/<button[^>]*disabled/);
    expect(form.match(/<li>[^<]+<strong>· Needed<\/strong><\/li>/g)).toEqual([expect.stringContaining(label)]);
    expect((await post(`${url}/publish`)).status).toBe(422);
    expect((await query('SELECT status FROM newsletter WHERE newsletter_id = $1', [id])).rows[0].status).toBe('draft');
    expect(await audits('newsletter_publish', id)).toHaveLength(0);
  });

  // Sources whose photos can't be used (none at all, or no newsletter
  // consent): Publish is allowed, and /news shows the issue with no image.
  it.each([
    ['no photo in its sources', () => [E.bakeryFeb], '<p>Read on.</p>'],
    ['only ineligible photos', () => [E.schoolServed], `<p>Read on.</p><p>{photo:${P.notForNewsletter}}</p><p>{photo:${P.pendingEntry}}</p>`],
  ])('publishes with %s and shows no cover image', async (_, sources, body) => {
    const { id } = await newsletter.createDraft({ start: START, end: END, userId: ids.editor, makeAi: recorder().makeAi });
    await query('DELETE FROM newsletter_source WHERE newsletter_id = $1', [id]);
    await query('INSERT INTO newsletter_source (newsletter_id, entry_id) SELECT $1, unnest($2::uuid[])', [id, sources()]);
    const url = `/admin/newsletters/${id}`;
    expect((await post(url, { subject: 'Library update', summary: 'New books arrived.', body_html: body })).status).toBe(303);
    const page = await get(url);
    expect(page.text.match(/<button[^>]*>Approve and publish to \/news<\/button>/)?.[0]).toMatch(/<button(?![^>]*disabled)/);
    expect(page.text).not.toContain('A cover photo (a linked source has a usable photo)');
    expect((await post(`${url}/publish`)).status).toBe(303);
    const published = await newsletter.getPublished(SLUG);
    expect(await newsletter.getNewsletterCover(published)).toBeNull();
    const publicPage = await pub(`/news/${SLUG}`);
    expect(publicPage.status).toBe(200);
    expect(publicPage.text).toContain('Read on.');
    expect(publicPage.text).not.toContain('news-issue-cover');
    expect(publicPage.text).not.toContain('impact-map-water-tank');
    expect(publicPage.text).not.toContain('/admin/newsletters/public-cover/');
    expect(publicPage.text).not.toContain('{photo:');
  });

  it('refuses Publish with "Choose a cover photo first" while a source has a usable photo and none is chosen', async () => {
    const { id } = await newsletter.createDraft({ start: START, end: END, userId: ids.editor, makeAi: recorder().makeAi });
    const url = `/admin/newsletters/${id}`;
    // The draft's sources include P.plain (usable); this body shows no photo.
    expect((await post(url, { subject: 'Library update', summary: 'New books arrived.', body_html: '<p>Read on.</p>' })).status).toBe(303);
    const page = await get(url);
    const form = page.text.match(new RegExp(`<form[^>]*action="${url}/publish"[^>]*>([\\s\\S]*?)</form>`))[1];
    expect(form).toMatch(/<button[^>]*disabled/);
    expect(form.match(/<li>[^<]+<strong>· Needed<\/strong><\/li>/g)).toEqual([expect.stringContaining('A cover photo')]);
    const refused = await post(`${url}/publish`);
    expect(refused.status).toBe(422);
    expect(refused.text).toContain('Choose a cover photo first.');
    expect((await query('SELECT status FROM newsletter WHERE newsletter_id = $1', [id])).rows[0].status).toBe('draft');
    expect(await audits('newsletter_publish', id)).toHaveLength(0);
    // Choosing a cover clears it.
    expect((await post(`${url}/cover`, { photo_id: P.plain })).status).toBe(303);
    expect((await post(`${url}/publish`)).status).toBe(303);
    expect((await query('SELECT status FROM newsletter WHERE newsletter_id = $1', [id])).rows[0].status).toBe('approved');
  });

  it('rejects an overlong summary and accepts 300 characters', async () => {
    const { id } = await newsletter.createDraft({ start: START, end: END, userId: ids.editor, makeAi: recorder().makeAi });
    const draft = (await newsletter.getForAdmin(id)).newsletter;
    const url = `/admin/newsletters/${id}`;
    const values = { subject: draft.subject, body_html: draft.body_html };
    expect((await post(url, { ...values, summary: 'x'.repeat(301) })).status).toBe(400);
    expect((await post(url, { ...values, summary: 'x'.repeat(300) })).status).toBe(303);
    expect((await post(`${url}/publish`)).status).toBe(303);
  });

  it('offers only eligible cover photos from linked sources, and checks crafted requests too', async () => {
    const { id } = await newsletter.createDraft({ start: START, end: END, userId: ids.editor, makeAi: recorder().makeAi });
    const url = `/admin/newsletters/${id}`;
    const coverIds = (html) => [...html.matchAll(/name="photo_id" value="([^"]+)"/g)].map((match) => match[1]).sort();
    expect(coverIds((await get(url)).text)).toEqual([P.plain, P.consented].sort());
    const options = { photo_id: P.notForNewsletter };
    expect((await post(`${url}/cover`, options)).status).toBe(422);
    expect((await post(`${url}/cover`, { photo_id: P.pendingEntry })).status).toBe(422);
    expect((await post(`${url}/cover`, { photo_id: P.plain }, 'editor', { token: false })).status).toBe(403);
    expect((await post(`${url}/cover`, { photo_id: P.plain }, 'editor', { origin: null })).status).toBe(403);
    expect((await post(`${url}/cover`, { photo_id: P.plain }, 'viewer')).status).toBe(403);
    expect((await post(`${url}/sources/remove`, { entry_id: E.schoolVisit })).status).toBe(303);
    expect((await post(`${url}/cover`, { photo_id: P.plain })).status).toBe(422); // still public, but unlinked
    expect(coverIds((await get(url)).text)).not.toContain(P.plain);

    expect((await post(`${url}/cover`, { photo_id: P.consented.toUpperCase() })).status).toBe(303);
    const { body_html: body } = (await newsletter.getForAdmin(id)).newsletter;
    expect(body.startsWith(`<p>{photo:${P.consented}}</p>`)).toBe(true);
    expect(body.split(`{photo:${P.consented}}`)).toHaveLength(2);
  });

  it('adds and removes approved sources through guarded forms and audits each actual change', async () => {
    const { id } = await newsletter.createDraft({ start: START, end: END, userId: ids.editor, makeAi: recorder().makeAi });
    const url = `/admin/newsletters/${id}`;
    const add = `${url}/sources/add`;
    const remove = `${url}/sources/remove`;
    const form = { entry_id: E.bakeryFeb };
    for (const route of [add, remove]) {
      expect((await post(route, form, 'editor', { token: false })).status).toBe(403);
      expect((await post(route, form, 'editor', { origin: 'https://other.example' })).status).toBe(403);
      expect((await post(route, form, 'viewer')).status).toBe(403);
    }
    for (const entry_id of [E.pending, E.rejected, E.outside, 'bad-id']) {
      expect((await post(add, { entry_id })).status).toBe(422);
    }
    expect((await post(add, form)).status).toBe(303);
    expect((await post(add, form)).status).toBe(303);
    let page = await get(url);
    expect(page.text).toContain(`href="/admin/review/${E.bakeryFeb}"`);
    expect(await audits('newsletter_src_add', id)).toMatchObject([{ user_id: ids.editor, details: form }]);
    expect((await post(remove, form)).status).toBe(303);
    expect((await post(remove, form)).status).toBe(303);
    page = await get(url);
    expect(page.text).not.toContain(`href="/admin/review/${E.bakeryFeb}"`);
    expect(await audits('newsletter_src_rm', id)).toMatchObject([{ user_id: ids.editor, details: form }]);
    expect((await post(`${url}/publish`)).status).toBe(303);
    expect((await post(add, form)).status).toBe(303);
    expect(await audits('newsletter_src_add', id)).toHaveLength(1);
  });

  it('AI down or slow -> every slot from the template, same structure and figures; one bad slot -> only that slot; real calls are logged', async () => {
    const down = await newsletter.createDraft({
      start: START, end: END, userId: ids.editor,
      makeAi: () => ({ complete: async () => { throw new AiUnavailableError('down'); } }),
    });
    expect(down).toMatchObject({ result: 'ok', aiGenerated: false, fallbackReason: 'the AI service was unavailable' });
    const d = await newsletter.getForAdmin(down.id);
    expect(d.newsletter.ai_generated).toBe(false);
    expect(d.figures).toHaveLength(7);
    for (let n = 1; n <= 7; n += 1) expect(d.newsletter.body_html).toContain(`{fig:${n}}`);
    expect(d.previewHtml).toContain('<li><strong>People served:</strong> 15</li><li><strong>Site visits:</strong> 1</li>');
    expect(d.previewHtml).toContain('<li><strong>Progress:</strong> 40% of its monthly target</li>');
    expect(d.origin).toEqual({ ai: false, reason: 'the AI service was unavailable' });
    expect((await get(`/admin/newsletters/${down.id}`)).text).toContain('Drafted from the template because: the AI service was unavailable');
    const templateHeadings = headings(d.newsletter.body_html);
    await newsletter.deleteDraft({ id: down.id, userId: ids.editor });

    const slow = await newsletter.createDraft({
      start: START, end: END, userId: ids.editor, timeoutMs: 50,
      makeAi: () => ({ complete: () => new Promise(() => {}) }),
    });
    expect(slow).toMatchObject({ result: 'ok', aiGenerated: false, fallbackReason: 'the AI took longer than 15 seconds' });
    expect(headings((await newsletter.getForAdmin(slow.id)).newsletter.body_html)).toEqual(templateHeadings);
    await newsletter.deleteDraft({ id: slow.id, userId: ids.editor });

    // An invented number in the intro: only the intro falls back.
    const sneaky = await newsletter.createDraft({ start: START, end: END, userId: ids.editor,
      makeAi: recorder(JSON.stringify({ ...JSON.parse(AI_JSON), intro: 'We reached 999 people.' })).makeAi });
    expect(sneaky.aiGenerated).toBe(true);
    expect(sneaky.fallbackReason).toMatch(/^some AI text was dropped: intro \(used a number it was not given\)/);
    const sneakyBody = (await newsletter.getForAdmin(sneaky.id)).newsletter.body_html;
    expect(sneakyBody).not.toContain('999');
    expect(sneakyBody).toMatch(/^<p>Here is what Solomon Rise and Care/);
    expect(sneakyBody).toContain('<p>More children came to read.</p>');
    expect(headings(sneakyBody)).toEqual(templateHeadings);
    await newsletter.deleteDraft({ id: sneaky.id, userId: ids.editor });

    // HTML in the reply never becomes markup.
    const html = await newsletter.createDraft({ start: START, end: END, userId: ids.editor,
      makeAi: recorder(JSON.stringify({ ...JSON.parse(AI_JSON), summary: '<script>x()</script>' })).makeAi });
    const htmlRow = (await newsletter.getForAdmin(html.id)).newsletter;
    expect(htmlRow.summary).toMatch(/^What SRCA’s field teams reported/);
    expect(htmlRow.body_html).not.toContain('script');
    await newsletter.deleteDraft({ id: html.id, userId: ids.editor });

    // The real driver (fake mode, failing) logs the call like the Coach does.
    const before = Number((await query(`SELECT count(*) FROM ai_call_log WHERE feature = 'newsletter_draft' AND status = 'error'`)).rows[0].count);
    const logged = await newsletter.createDraft({ start: START, end: END, userId: ids.editor, makeAi: (t) => createAi({ timeoutMs: t, failFeatures: 'all' }) });
    expect(logged.aiGenerated).toBe(false);
    const after = Number((await query(`SELECT count(*) FROM ai_call_log WHERE feature = 'newsletter_draft' AND status = 'error'`)).rows[0].count);
    expect(after).toBe(before + 1);
    await newsletter.deleteDraft({ id: logged.id, userId: ids.editor });
  });

  it('only admin and editor can create, approve, publish, hide and delete; viewer reads; CSRF and same-origin are enforced', async () => {
    // Viewer: reads the list, sees no form, and every POST is refused.
    const list = await get('/admin/newsletters', 'viewer');
    expect(list.status).toBe(200);
    expect(list.text).toContain('href="/admin/newsletters"');               // nav link for every staff role
    expect(list.text).not.toContain('action="/admin/newsletters"');
    expect((await post('/admin/newsletters', { period_start: START, period_end: END }, 'viewer')).status).toBe(403);

    // Editor creates through the form (the fake AI driver writes the text).
    const made = await post('/admin/newsletters', { period_start: START, period_end: END });
    expect(made.status).toBe(303);
    const id = Number(made.headers.location.split('/').pop());
    expect(await audits('newsletter_create', id)).toHaveLength(1);
    // The same period again goes to the existing issue.
    expect((await post('/admin/newsletters', { period_start: START, period_end: END })).headers.location).toBe(`/admin/newsletters/${id}`);
    expect((await post('/admin/newsletters', { period_start: END, period_end: START })).status).toBe(400);

    // Missing token, foreign origin, no origin at all: refused, nothing changes.
    expect((await post(`/admin/newsletters/${id}/publish`, {}, 'editor', { token: false })).status).toBe(403);
    expect((await post(`/admin/newsletters/${id}/publish`, {}, 'editor', { origin: 'https://evil.example' })).status).toBe(403);
    expect((await post(`/admin/newsletters/${id}/publish`, {}, 'editor', { origin: null })).status).toBe(403);
    expect((await post(`/admin/newsletters/${id}/publish`, {}, 'viewer')).status).toBe(403);
    expect((await query(`SELECT status FROM newsletter WHERE newsletter_id = $1`, [id])).rows[0].status).toBe('draft');
    expect((await pub(`/news/${SLUG}`)).status).toBe(404);

    // Viewer sees the draft read-only.
    const asViewer = await get(`/admin/newsletters/${id}`, 'viewer');
    expect(asViewer.status).toBe(200);
    expect(asViewer.text).not.toContain('/publish');
    expect(asViewer.text).not.toContain('name="body_html"');

    // Admin approves and publishes.
    const ok = await post(`/admin/newsletters/${id}/publish`, {}, 'admin');
    expect(ok.status).toBe(303);
    const row = (await query(`SELECT * FROM newsletter WHERE newsletter_id = $1`, [id])).rows[0];
    expect(row).toMatchObject({ status: 'approved', approved_by: ids.admin, slug: SLUG });
    expect(row.approved_at).toBeTruthy();
    expect(row.web_published_at).toBeTruthy();
    expect(await audits('newsletter_publish', id)).toMatchObject([{ user_id: ids.admin, details: { slug: SLUG } }]);
    // Approved issues can't be edited or deleted.
    await post(`/admin/newsletters/${id}`, { subject: 'Changed', summary: 'x', body_html: '<p>x</p>' });
    expect((await query(`SELECT subject FROM newsletter WHERE newsletter_id = $1`, [id])).rows[0].subject).not.toBe('Changed');
    await post(`/admin/newsletters/${id}/delete`);
    expect((await query(`SELECT 1 FROM newsletter WHERE newsletter_id = $1`, [id])).rowCount).toBe(1);

    // /news displays the latest issue in full and the issue also has a stable URL.
    const news = await pub('/news');
    expect(news.status).toBe(200);
    expect(news.text).toContain('class="news-issue-page news-issue-inline"');
    expect(news.text).not.toContain(`href="/news/${SLUG}"`);
    expect(news.text).toContain(row.subject);
    expect(news.text).toContain('Mere’s reading corner');
    expect(news.text).not.toMatch(/\{(fig|story|photo):/);
    const issue = await pub(`/news/${SLUG}`);
    expect(issue.status).toBe(200);
    expect(issue.text).toContain(`class="news-issue-summary">${row.summary}</p>`);
    expect(issue.text).toContain('Mere’s reading corner');
    expect(issue.text).not.toContain('/admin/review/');
    expect(issue.text).not.toMatch(/\{(fig|story|photo):/);

    // Hide: viewer can't; a reason is required; then it's gone.
    expect((await post(`/admin/newsletters/${id}/hide`, { reason: 'Typo' }, 'viewer')).status).toBe(403);
    expect((await post(`/admin/newsletters/${id}/hide`, { reason: 'Typo' }, 'editor', { token: false })).status).toBe(403);
    expect((await post(`/admin/newsletters/${id}/hide`, { reason: '   ' })).status).toBe(400);
    expect((await post(`/admin/newsletters/${id}/hide`, { reason: 'Wrong business named' })).status).toBe(303);
    expect((await query(`SELECT web_hidden_by, web_hidden_reason FROM newsletter WHERE newsletter_id = $1`, [id])).rows[0])
      .toEqual({ web_hidden_by: ids.editor, web_hidden_reason: 'Wrong business named' });
    expect(await audits('newsletter_hide', id)).toMatchObject([{ user_id: ids.editor, details: { reason: 'Wrong business named' } }]);
    expect((await pub(`/news/${SLUG}`)).status).toBe(404);
    expect((await pub('/news')).text).not.toContain(row.subject);
    await query(`DELETE FROM newsletter WHERE newsletter_id = $1`, [id]);

    // Delete: drafts only, through the confirm page, audited.
    const draft = await newsletter.createDraft({ start: START, end: END, userId: ids.editor, makeAi: recorder().makeAi });
    expect((await get(`/admin/newsletters/${draft.id}/delete`)).status).toBe(200);
    expect((await get(`/admin/newsletters/${draft.id}/delete`, 'viewer')).status).toBe(403);
    expect((await post(`/admin/newsletters/${draft.id}/delete`, {}, 'viewer')).status).toBe(403);
    expect((await post(`/admin/newsletters/${draft.id}/delete`)).status).toBe(303);
    expect((await query(`SELECT 1 FROM newsletter WHERE newsletter_id = $1`, [draft.id])).rowCount).toBe(0);
    expect(await audits('newsletter_delete', draft.id)).toHaveLength(1);
  });

  it('Redraft: drafts only, editor and admin only, CSRF and same-origin enforced, audited, same period, replaces the text', async () => {
    const { id } = await newsletter.createDraft({ start: START, end: END, userId: ids.editor,
      makeAi: () => ({ complete: async () => { throw new AiUnavailableError('down'); } }) });
    const url = `/admin/newsletters/${id}`;
    expect((await get(url)).text).toContain(`action="${url}/redraft"`);
    expect((await get(url, 'viewer')).text).not.toContain('/redraft');
    await query('UPDATE newsletter SET subject = $2 WHERE newsletter_id = $1', [id, 'Staff edit']);

    expect((await post(`${url}/redraft`, {}, 'viewer')).status).toBe(403);
    expect((await post(`${url}/redraft`, {}, 'editor', { token: false })).status).toBe(403);
    expect((await post(`${url}/redraft`, {}, 'editor', { origin: 'https://evil.example' })).status).toBe(403);
    expect((await query('SELECT subject FROM newsletter WHERE newsletter_id = $1', [id])).rows[0].subject).toBe('Staff edit');
    expect(await audits('newsletter_redraft', id)).toHaveLength(0);

    // Through the route (the fake AI driver, which answers in JSON).
    expect((await post(`${url}/redraft`, {}, 'admin')).status).toBe(303);
    const row = (await query('SELECT * FROM newsletter WHERE newsletter_id = $1', [id])).rows[0];
    expect(row).toMatchObject({ subject: 'Fake newsletter subject', ai_generated: true, period_start: expect.any(Date) });
    expect(row.body_html).toMatch(/^<p>Fake newsletter draft: highlights from approved entries go here\.<\/p>/);
    expect(await audits('newsletter_redraft', id)).toMatchObject([{ user_id: ids.admin, details: { period_start: START, period_end: END, ai_generated: true } }]);
    const sources = (await query('SELECT entry_id FROM newsletter_source WHERE newsletter_id = $1', [id])).rows.map((r) => r.entry_id);
    expect(sources.sort()).toEqual([E.schoolVisit, E.schoolServed, E.marketVisit, E.bakeryMar].sort());
    expect((await get(url)).text).toMatch(/Drafted by AI\. Some parts are from the template because/);

    // Once approved, Redraft changes nothing.
    await post(`${url}/publish`, {}, 'admin');
    const before = (await query('SELECT body_html FROM newsletter WHERE newsletter_id = $1', [id])).rows[0].body_html;
    expect((await post(`${url}/redraft`, {}, 'admin')).status).toBe(303);
    expect((await query('SELECT body_html FROM newsletter WHERE newsletter_id = $1', [id])).rows[0].body_html).toBe(before);
    expect(await audits('newsletter_redraft', id)).toHaveLength(1);
    expect((await get(url)).text).not.toContain('/redraft');
  });

  it('withdrawing a consent removes that story and photo from a published issue; other content stays', async () => {
    const out = await newsletter.createDraft({ start: START, end: END, userId: ids.editor, makeAi: recorder().makeAi });
    await newsletter.selectCover({ id: out.id, photoId: P.consented });
    expect(await newsletter.approveAndPublish({ id: out.id, userId: ids.editor })).toMatchObject({ result: 'ok' });
    const published = await newsletter.getPublished(SLUG);
    const cover = await newsletter.getNewsletterCover(published);
    expect(cover).toEqual({
      url: `/admin/newsletters/public-cover/${SLUG}/${P.consented}`,
      alt: 'A reader at the market library', width: 1024, height: 768,
    });
    expect((await pub(cover.url)).status).toBe(200);
    expect((await pub('/news')).text).toContain(cover.url);
    const before = await pub(`/news/${SLUG}`);
    expect(before.text).toContain('Mere’s reading corner');
    expect(before.text).toContain('Mere Kaku now reads');
    expect(before.text).toContain('A reader at the market library');
    expect(before.text).toContain('Books on the new shelf');
    expect(before.text).toMatch(/<img [^>]*loading="lazy"/);

    await query(`UPDATE consent_record SET withdrawn_at = now(), withdrawn_by = $2 WHERE consent_id = $1`, [C.yes, ids.editor]);
    expect(await newsletter.getNewsletterCover(published)).toMatchObject({ alt: 'Books on the new shelf' });
    expect(await newsletter.getNewsletterCover({ body_html: `<p>{photo:${P.consented}}</p>` })).toBeNull();
    expect((await pub(cover.url)).status).toBe(404);
    expect((await pub('/news')).text).not.toContain(cover.url);
    const after = await pub(`/news/${SLUG}`);
    expect(after.status).toBe(200);
    expect(after.text).not.toContain('Mere');
    expect(after.text).not.toContain('A reader at the market library');
    expect(after.text).not.toContain(P.consented);
    expect(after.text).toContain('Books on the new shelf');     // no people in it: stays
    expect(after.text).toContain('15');                         // figures unchanged

    await query(`UPDATE consent_record SET withdrawn_at = NULL, withdrawn_by = NULL WHERE consent_id = $1`, [C.yes]);
    await query(`DELETE FROM newsletter WHERE newsletter_id = $1`, [out.id]);
  });

  it('HTML is sanitized on save and on render: a <script> in the body never reaches the page', async () => {
    const out = await newsletter.createDraft({ start: START, end: END, userId: ids.editor, makeAi: recorder().makeAi });
    const res = await post(`/admin/newsletters/${out.id}`, {
      subject: 'Hello <b>there</b> {fig:1}', summary: 'Short.',
      body_html: '<p>Served {fig:1}.</p><script>alert("x")</script><img src="https://evil.example/a.png" onerror="alert(1)"><p><a href="javascript:alert(2)">click</a></p>',
    });
    expect(res.status).toBe(303);
    const saved = (await query(`SELECT subject, body_html FROM newsletter WHERE newsletter_id = $1`, [out.id])).rows[0];
    expect(saved.subject).toBe('Hello there');
    expect(saved.body_html).toBe('<p>Served {fig:1}.</p><p><a>click</a></p>');

    // Even if bad HTML got into the database another way, rendering strips it.
    await query(`UPDATE newsletter SET body_html = body_html || '<script>alert("y")</script><p onmouseover="z()">Hi</p>' WHERE newsletter_id = $1`, [out.id]);
    await newsletter.selectCover({ id: out.id, photoId: P.plain });
    expect(await newsletter.approveAndPublish({ id: out.id, userId: ids.editor })).toMatchObject({ result: 'ok' });
    const page = await pub(`/news/${SLUG}`);
    expect(page.status).toBe(200);
    expect(page.text).toContain('Served 15.');
    expect(page.text).not.toContain('alert(');
    expect(page.text).not.toContain('onmouseover');
    expect(page.text).not.toContain('evil.example');
    await query(`DELETE FROM newsletter WHERE newsletter_id = $1`, [out.id]);
  });

  it('/news keeps its empty-state text when nothing is published, and unknown slugs are 404', async () => {
    await query(`DELETE FROM newsletter WHERE period_start >= '2025-01-01' AND period_end <= '2025-12-31'`);
    const res = await pub('/news');
    if (!(await query(`SELECT 1 FROM v_public_newsletters`)).rowCount) {
      expect(res.text).toContain('Newsletter issues will appear here as they’re published.');
    }
    expect((await pub('/news/2025-01-01-to-2025-01-14')).status).toBe(404);
    expect((await pub('/news/not-a-slug')).status).toBe(404);
  });

  it('the database refuses a web-published issue that is not approved, and a hidden one with no hider', async () => {
    const bad = query(`INSERT INTO newsletter (period_start, period_end, status, web_published_at) VALUES ('2025-02-01', '2025-02-02', 'draft', now())`);
    await expect(bad).rejects.toThrow(/newsletter_web_needs_approval/);
    const bad2 = query(`INSERT INTO newsletter (period_start, period_end, status, slug, approved_by, web_published_at, web_hidden_at)
                        VALUES ('2025-02-03', '2025-02-04', 'approved', 'x', $1, now(), now())`, [ids.editor]);
    await expect(bad2).rejects.toThrow(/newsletter_hidden_together/);
    await query(`INSERT INTO newsletter (period_start, period_end) VALUES ('2025-02-05', '2025-02-06')`);
    await expect(query(`INSERT INTO newsletter (period_start, period_end) VALUES ('2025-02-05', '2025-02-06')`)).rejects.toThrow(/newsletter_period_unique/);
    await query(`DELETE FROM newsletter WHERE period_start = '2025-02-05'`);
  });

  it('migration 001 adds exactly what srca-website-schema.sql has, and db:init does not run it', async () => {
    const shape = async (client) => {
      const cols = (await client.query(
        `SELECT column_name, data_type, character_maximum_length, is_nullable FROM information_schema.columns
         WHERE table_name = 'newsletter' ORDER BY column_name`)).rows;
      const cons = (await client.query(
        `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'newsletter'::regclass ORDER BY conname`)).rows;
      const view = (await client.query(`SELECT pg_get_viewdef('v_public_newsletters'::regclass) AS def`)).rows[0].def;
      return { cols, cons, view };
    };
    const sql = fs.readFileSync(path.resolve('db/migrations/001_newsletter_news_page.sql'), 'utf8');
    expect(sql).toMatch(/^BEGIN;$/m);
    expect(sql).toMatch(/^COMMIT;$/m);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const fromSchema = await shape(client);
      // Back to the database as it was before this change...
      await client.query(`DROP VIEW v_public_newsletters`);
      await client.query(`ALTER TABLE newsletter DROP COLUMN slug, DROP COLUMN summary, DROP COLUMN recipient_count,
        DROP COLUMN web_published_at, DROP COLUMN web_hidden_at, DROP COLUMN web_hidden_by, DROP COLUMN web_hidden_reason,
        DROP CONSTRAINT newsletter_period_unique`);
      // ...then the migration (its own BEGIN/COMMIT removed: this test rolls back).
      await client.query(sql.replace(/^(BEGIN|COMMIT);$/gm, ''));
      expect(await shape(client)).toEqual(fromSchema);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    expect(fs.readFileSync(path.resolve('scripts/init-db.js'), 'utf8')).not.toMatch(/migrations/);
  });
});
