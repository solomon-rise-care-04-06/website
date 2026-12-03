// Newsletter by email (lib/newsletter.js sendIssue, lib/subscribers.js,
// lib/newsletter-email.js, the /news signup and unsubscribe routes, and
// /admin/newsletters/subscribers).
//
// Checks, from the brief: only people who opted in and haven't unsubscribed
// get a recipient row; approving twice gives one row and one email per
// person; a story whose consent is withdrawn after approval is missing from
// the sent email; a template draft (AI down) gets the same layout; the
// unsubscribe link works and that person gets nothing next time; signup
// needs the consent tick and is rate-limited; hiding an issue mid-send stops
// the rest. Plus: retry failed, admin access, CSV export audit, migration 006.
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { describeDb } from './helpers/db.js';
import app from '../app.js';
import poolModule from '../db/pool.js';
import staffSession from './helpers/staff-session.js';

// Loaded with Node's require, the same instances app.js uses; otherwise
// setSender would change a different copy of lib/newsletter.js.
const require = createRequire(import.meta.url);
const newsletter = require('../lib/newsletter.js');
const subscribers = require('../lib/subscribers.js');
const newsletterEmail = require('../lib/newsletter-email.js');

const { pool, query } = poolModule;
const { createStaffSession } = staffSession;
const { renderEmail, htmlToText } = newsletterEmail;
const SECRET = process.env.SESSION_SECRET;
const HOST = 'mail.test';
const ORIGIN = `http://${HOST}`;
const uuid = () => crypto.randomUUID();
const START = '2025-05-01';
const END = '2025-05-14';
const SLUG = `${START}-to-${END}`;
const LINKS = { issueUrl: 'https://www.solomonrisecare.com/news/2025-05-01-to-2025-05-14', unsubscribeUrl: 'https://www.solomonrisecare.com/news/unsubscribe/00000000-0000-4000-8000-000000000000' };

// ---------------------------------------------------------------------------
// Pure: the one fixed template
// ---------------------------------------------------------------------------
const SAMPLE = {
  subject: 'Reading and business news',
  summary: 'A good fortnight for readers & bakers.',
  periodLabel: '1–14 May 2025',
  bodyHtml: '<p>Our readers: 15 people.</p><h2>Stories from the field</h2><div class="news-story"><h3>Mere’s reading corner</h3><p>She reads every afternoon.</p></div><ul><li>Test Bakery: 4 people employed</li></ul><p>See <a href="https://www.solomonrisecare.com/about">who we are</a>.</p>',
};

it('renderEmail: one fixed layout (snapshot), inline styles, unsubscribe link and button, no images', () => {
  const email = renderEmail(SAMPLE, LINKS);
  expect(email.subject).toBe('Reading and business news');
  expect(email.html).toMatchSnapshot();
  expect(email.text).toMatchSnapshot();
  expect(email.html).not.toMatch(/<img|<style|<script|class="/i);
  expect(email.html).toContain(`href="${LINKS.unsubscribeUrl}"`);
  expect(email.html).toContain(`href="${LINKS.issueUrl}"`);
  expect(email.html).toContain('Read it on our website');
  expect(email.html).toContain('A good fortnight for readers &amp; bakers.');
  expect(email.text).toContain(`Unsubscribe: ${LINKS.unsubscribeUrl}`);
  expect(email.text).toContain('- Test Bakery: 4 people employed');
  expect(email.text).toContain('who we are (https://www.solomonrisecare.com/about)');
});

it('renderEmail escapes the subject and summary, and keeps the subject on one line', () => {
  const email = renderEmail({ ...SAMPLE, subject: 'Hi <b>there</b>\r\nBcc: x@evil.example', summary: '<script>x</script>' }, LINKS);
  expect(email.subject).toBe('Hi <b>there</b> Bcc: x@evil.example');
  expect(email.html).toContain('Hi &lt;b&gt;there&lt;/b&gt; Bcc: x@evil.example');
  expect(email.html).not.toContain('<script>');
});

it('a structured template draft (AI down) gets the same frame as an AI draft, and every body tag is styled inline', () => {
  const period = { start: START, end: END };
  const figures = [
    { n: 1, metric: 'people_served', subject: 'Education', value: 15, sort: 1, label: 'People served: Education' },
    { n: 2, metric: 'site_visits', subject: 'Education', value: 1, sort: 1, label: 'Site visits: Education' },
    { n: 3, metric: 'employees', subject: 'Test Bakery', value: 4, month: '2025-05-01', businessId: 1, label: 'People employed' },
    { n: 4, metric: 'monthly_revenue', subject: 'Test Bakery', value: 2000, month: '2025-05-01', businessId: 1, label: 'Monthly revenue' },
    { n: 5, metric: 'percent_of_target', subject: 'Test Bakery', value: 40, month: '2025-05-01', businessId: 1, label: 'Percent of target' },
  ];
  const st = newsletter.issueStructure({
    period, figures,
    entries: [{ place_kind: 'project', place_name: 'Test School Literacy', pillar_name: 'Education', sort_order: 1, feature_in_newsletter: true }],
    businesses: [{ business_id: 1, what_it_does: 'Bakes bread for market stalls.', start_date: '2024-03-01', self_sustain_target_sbd: '5000.00' }],
  });
  const draft = newsletter.templateDraft(st);
  const bodyHtml = newsletter.renderBody(draft.body, { figures, stories: new Map(), photos: new Map(), coverId: null });
  const fromTemplate = renderEmail({ subject: draft.subject, summary: draft.summary, periodLabel: '1–14 May 2025', bodyHtml }, LINKS);
  expect(fromTemplate.html).toMatchSnapshot();
  // Every h2, h3, strong, ul and li in the body carries an inline style.
  expect(fromTemplate.html).not.toMatch(/<(h2|h3|strong|em|ul|ol|li|p)>/);
  expect(fromTemplate.html).toContain('<h3 style="margin:20px 0 8px;font-size:17px;line-height:1.3;font-weight:600;color:#215B33">Test Bakery</h3>');
  expect(fromTemplate.html).toContain('<strong style="font-weight:700;color:#215B33">Progress:</strong> 40% of its monthly target');
  // Same frame: everything outside the body is identical to an AI-written issue's.
  const frame = (html) => html.replace(/<h1[\s\S]*?<\/h1>/, '').replace(/<p style="margin:0 0 24px[\s\S]*?<\/p>/, '')
    .replace(/(<td style="padding:32px 32px 8px">)[\s\S]*?(<\/td>)/, '$1$2').replace(/<title>.*<\/title>/, '').replace(/opacity:0">.*?<\/div>/, '');
  expect(frame(fromTemplate.html)).toBe(frame(renderEmail(SAMPLE, LINKS).html));
});

it('htmlToText turns lists, headings and entities into readable text', () => {
  expect(htmlToText('<h2>A &amp; B</h2><ul><li>One</li><li>Two</li></ul><p>&#123;x&#125;</p>')).toBe('A & B\n- One\n- Two\n{x}');
});

it('toCsv neutralises spreadsheet formulas and quotes commas', () => {
  const csv = subscribers.toCsv([
    { email: 'a@example.org', first_name: '=HYPERLINK("x")', last_name: 'Smith, Jr', newsletter_source: 'signup', consent_at: null, unsubscribed_at: null },
    { email: 'gone@example.org', first_name: 'Gone', unsubscribed_at: new Date() },
  ]);
  expect(csv).toBe('email,first_name,last_name,joined_via,consent_at\r\na@example.org,"\'=HYPERLINK(""x"")","Smith, Jr",signup,\r\n');
});

it('checkEmail accepts normal addresses and rejects junk', () => {
  expect(subscribers.checkEmail(' Gary.Smith@Example.org ')).toEqual({ email: 'gary.smith@example.org' });
  for (const bad of ['', 'no-at-sign', 'a@b', 'a b@example.org', 'x@example.org\r\nBcc: y@evil.example', `${'a'.repeat(250)}@example.org`]) {
    expect(subscribers.checkEmail(bad).error).toBeTruthy();
  }
});

// ---------------------------------------------------------------------------
// Database: subscribers, approval, sending
// ---------------------------------------------------------------------------
describeDb('newsletter email', () => {
  let ids, cookies, csrf;
  const sent = [];                       // what the stub sender received
  let failNext = 0;                      // make the next N sends fail
  let onSend = null;                     // optional hook per send
  const stubSender = async (email) => {
    if (onSend) await onSend(email);
    if (failNext > 0) { failNext -= 1; return undefined; }
    sent.push(email);
    return `stub-${sent.length}`;
  };

  const ip = () => `203.0.113.${Math.floor(Math.random() * 250) + 1}`;
  const get = (p, who = 'editor') => request(app).get(p).set('Host', HOST).set('Cookie', cookies[who]);
  const pub = (p) => request(app).get(p).set('Host', HOST).set('X-Forwarded-For', ip());
  const pubPost = (p, form = {}, forwardedFor = ip()) => request(app).post(p).set('Host', HOST).set('X-Forwarded-For', forwardedFor).type('form').send(form);
  const post = (p, form = {}, who = 'editor', { token = true, origin = ORIGIN } = {}) => {
    const r = request(app).post(p).set('Host', HOST).set('Cookie', cookies[who]).type('form');
    if (origin) r.set('Origin', origin);
    return r.send(token ? { _csrf: csrf[who], ...form } : form);
  };
  const audits = async (action) => (await query(`SELECT user_id, record_id, details FROM audit_log WHERE action = $1 ORDER BY audit_id`, [action])).rows;
  const rowsFor = async (id) => (await query(
    `SELECT l.status, l.to_address, l.body_text FROM email_log l WHERE l.newsletter_id = $1 AND l.template = 'newsletter' ORDER BY l.to_address`, [id])).rows;
  // Wait for a background send (started by the publish or retry route) to finish.
  const settle = async (id) => {
    for (let i = 0; i < 100; i += 1) {
      const { rows: [r] } = await query(`SELECT count(*)::int AS n FROM email_log WHERE newsletter_id = $1 AND template = 'newsletter' AND status = 'approved'`, [id]);
      if (!r.n) { await new Promise((ok) => { setTimeout(ok, 20); }); return; }
      await new Promise((ok) => { setTimeout(ok, 20); });
    }
    throw new Error('sending did not finish');
  };

  // With sending off nothing clears the queue, so just give a background send time to (wrongly) run.
  const pause = () => new Promise((ok) => { setTimeout(ok, 150); });

  const addContact = async (email, { optIn = true, unsubscribed = false } = {}) => (await query(
    `INSERT INTO contact (email, first_name, newsletter_opt_in, consent_at, unsubscribed_at)
     VALUES ($1, 'Test', $2, now(), $3)
     ON CONFLICT (email) DO UPDATE SET newsletter_opt_in = EXCLUDED.newsletter_opt_in, unsubscribed_at = EXCLUDED.unsubscribed_at, consent_at = now()
     RETURNING contact_id, unsubscribe_token`,
    [email, optIn, unsubscribed ? new Date() : null])).rows[0];

  // One approved entry with a published story whose single consent allows the newsletter.
  const E = {};
  const C = {};
  const S = {};
  const makeDraft = async () => {
    const out = await newsletter.createDraft({
      start: START, end: END, userId: ids.editor,
      // JSON prose slots (lib/newsletter.js parseAiDraft); the structure and figures come from code.
      makeAi: () => ({ complete: async () => ({ text: JSON.stringify({ subject: 'May update', summary: 'Readers and stories.', intro: 'Readers came every week.' }) }) }),
    });
    expect(out.result).toBe('ok');
    return out.id;
  };

  beforeAll(async () => {
    newsletter.setSender(stubSender);
    await query(`INSERT INTO app_user (email, full_name, role) VALUES
                   ('viewer@example.org', 'Test Viewer', 'viewer'), ('admin@example.org', 'Test Admin', 'admin')
                 ON CONFLICT (email) DO NOTHING`);
    ids = (await query(
      `SELECT (SELECT project_id FROM project WHERE slug='test-school-literacy') AS school,
              (SELECT user_id FROM app_user WHERE email='agent@example.org') AS agent,
              (SELECT user_id FROM app_user WHERE email='editor@example.org') AS editor,
              (SELECT user_id FROM app_user WHERE email='viewer@example.org') AS viewer,
              (SELECT user_id FROM app_user WHERE email='admin@example.org') AS admin`)).rows[0];
    const mk = (id, role) => createStaffSession(pool, { id, role }, SECRET);
    const made = { editor: await mk(ids.editor, 'editor'), admin: await mk(ids.admin, 'admin'), viewer: await mk(ids.viewer, 'viewer') };
    cookies = Object.fromEntries(Object.entries(made).map(([k, v]) => [k, v.cookie]));
    csrf = Object.fromEntries(Object.entries(made).map(([k, v]) => [k, v.csrf]));

    E.visit = uuid();
    await query(
      `INSERT INTO field_entry (entry_id, project_id, entry_type, entry_date, people_served, latitude, longitude, recorded_by, recorded_at, review_status)
       VALUES ($1, $2, 'visit', '2025-05-03', 12, -9.433, 159.95, $3, now(), 'approved')`, [E.visit, ids.school, ids.agent]);
    C.ok = uuid();
    await query(`INSERT INTO consent_record (consent_id, person_name, method, allow_website, allow_newsletter, given_at, recorded_by)
                 VALUES ($1, 'Mere Kaku', 'verbal', true, true, now(), $2)`, [C.ok, ids.agent]);
    S.ok = uuid();
    await query(`INSERT INTO story (story_id, entry_id, title, body, status) VALUES ($1, $2, 'Mere’s reading corner', 'Mere reads to six children.', 'published')`, [S.ok, E.visit]);
    await query(`INSERT INTO story_consent (story_id, consent_id) VALUES ($1, $2)`, [S.ok, C.ok]);
  });

  // Each test starts with no subscribers and no issue for the period. Other
  // test files' subscribers are switched off here and put back in afterAll,
  // so the recipient lists below are exactly ours.
  let othersOptedIn = null;
  const clean = async () => {
    othersOptedIn ??= (await query(`SELECT contact_id FROM contact WHERE newsletter_opt_in AND email NOT LIKE '%@subs.test'`)).rows.map((r) => r.contact_id);
    await query(`DELETE FROM email_log WHERE template = 'newsletter' AND newsletter_id IN (SELECT newsletter_id FROM newsletter WHERE period_start = $1 AND period_end = $2)`, [START, END]);
    await query(`DELETE FROM newsletter WHERE period_start = $1 AND period_end = $2`, [START, END]);
    await query(`UPDATE contact SET newsletter_opt_in = false WHERE newsletter_opt_in`);
    // Contacts are never deleted (the status-history trigger logs each one); ours are reset instead.
    await query(`UPDATE contact SET unsubscribed_at = NULL, newsletter_source = NULL WHERE email LIKE '%@subs.test'`);
    await query(`UPDATE consent_record SET withdrawn_at = NULL WHERE consent_id = $1`, [C.ok]);
    sent.length = 0;
    failNext = 0;
    onSend = null;
  };
  beforeEach(clean);
  afterEach(() => { onSend = null; });
  afterAll(async () => {
    await clean();
    if (othersOptedIn?.length) await query(`UPDATE contact SET newsletter_opt_in = true WHERE contact_id = ANY($1::int[])`, [othersOptedIn]);
    newsletter.setSender(null);
  });

  it('only people who opted in and have not unsubscribed get a recipient row; approval queues and the send delivers', async () => {
    await addContact('in@subs.test');
    await addContact('out@subs.test', { optIn: false });
    await addContact('left@subs.test', { unsubscribed: true });
    const id = await makeDraft();
    const res = await post(`/admin/newsletters/${id}/publish`);
    expect(res.status).toBe(303);
    await settle(id);
    expect(await rowsFor(id)).toEqual([{ status: 'sent', to_address: 'in@subs.test', body_text: null }]);
    expect(sent.map((e) => e.to)).toEqual(['in@subs.test']);
    const { rows: [n] } = await query('SELECT status, recipient_count, sent_at FROM newsletter WHERE newsletter_id = $1', [id]);
    expect(n).toMatchObject({ status: 'sent', recipient_count: 1 });
    expect(n.sent_at).toBeTruthy();
    // The flash says how many, and the issue page shows the counts.
    const page = await get(`/admin/newsletters/${id}`);
    expect(page.text).toContain('Emailing 1 subscriber.');
    expect(page.text).toMatch(/1 of 1 sent/);
    // The issue is still on /news after its status becomes 'sent'.
    expect((await pub(`/news/${SLUG}`)).status).toBe(200);
    expect(await audits('newsletter_publish')).toEqual(expect.arrayContaining([expect.objectContaining({ record_id: String(id), details: expect.objectContaining({ recipients: 1 }) })]));
  });

  it('the email itself: fixed format, the right links and List-Unsubscribe headers, the approved story, no photos, no AI', async () => {
    const c = await addContact('reader@subs.test');
    const id = await makeDraft();
    await newsletter.approveAndPublish({ id, userId: ids.editor });
    await newsletter.sendIssue(id, { intervalMs: 0 });
    expect(sent).toHaveLength(1);
    const [email] = sent;
    expect(email.subject).toBe('May update');
    expect(email.html).toContain('Mere’s reading corner');
    expect(email.html).toContain('Readers came every week.');
    expect(email.html).toContain('<strong style="font-weight:700;color:#215B33">People served:</strong> 12');
    expect(email.html).toContain(`/news/${SLUG}"`);
    expect(email.html).toContain(`/news/unsubscribe/${c.unsubscribe_token}"`);
    expect(email.html).not.toMatch(/<img/i);
    expect(email.body).toContain('Mere reads to six children.');
    expect(email.headers['List-Unsubscribe']).toBe(`<https://www.solomonrisecare.com/news/unsubscribe/${c.unsubscribe_token}>`);
    expect(email.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
  });

  it('approve and publish clicked twice: one row per person, one email each', async () => {
    await addContact('a@subs.test');
    await addContact('b@subs.test');
    const id = await makeDraft();
    const [first, second] = await Promise.all([post(`/admin/newsletters/${id}/publish`), post(`/admin/newsletters/${id}/publish`)]);
    expect([first.status, second.status]).toEqual([303, 303]);
    await settle(id);
    await newsletter.sendIssue(id, { intervalMs: 0 });      // a second run finds nothing to send
    expect((await rowsFor(id)).map((r) => [r.to_address, r.status])).toEqual([['a@subs.test', 'sent'], ['b@subs.test', 'sent']]);
    expect(sent.map((e) => e.to).sort()).toEqual(['a@subs.test', 'b@subs.test']);
    // The database refuses a second row for the same person and issue.
    const { rows: [one] } = await query(`SELECT contact_id FROM contact WHERE email = 'a@subs.test'`);
    await expect(query(`INSERT INTO email_log (template, to_address, contact_id, newsletter_id) VALUES ('newsletter', 'a@subs.test', $1, $2)`, [one.contact_id, id]))
      .rejects.toThrow(/email_log_newsletter_once/);
  });

  it('a story whose consent is withdrawn after approval is missing from the sent email', async () => {
    await addContact('reader@subs.test');
    const id = await makeDraft();
    await newsletter.approveAndPublish({ id, userId: ids.editor });
    await query(`UPDATE consent_record SET withdrawn_at = now() WHERE consent_id = $1`, [C.ok]);
    await newsletter.sendIssue(id, { intervalMs: 0 });
    expect(sent).toHaveLength(1);
    expect(sent[0].html).not.toContain('reading corner');
    expect(sent[0].body).not.toContain('Mere');
    expect(sent[0].html).toContain('Readers came every week.');
  });

  it('hiding the issue partway through sending stops the rest', async () => {
    for (const n of [1, 2, 3, 4]) await addContact(`r${n}@subs.test`);
    const id = await makeDraft();
    await newsletter.approveAndPublish({ id, userId: ids.editor });
    onSend = async () => {
      if (sent.length === 1) await newsletter.hideFromWeb({ id, reason: 'Wrong figure', userId: ids.editor });
    };
    const tally = await newsletter.sendIssue(id, { intervalMs: 0 });
    expect(tally).toMatchObject({ stopped: true, sent: 2 });
    const statuses = (await rowsFor(id)).map((r) => r.status);
    expect(statuses.filter((s) => s === 'sent')).toHaveLength(2);
    expect(statuses.filter((s) => s === 'approved')).toHaveLength(2);
    expect((await query('SELECT status FROM newsletter WHERE newsletter_id = $1', [id])).rows[0].status).toBe('approved');
    // Retry isn't offered for a hidden issue.
    expect(await newsletter.retryFailed({ id, userId: ids.editor })).toEqual({ result: 'not_on_web' });
  });

  it('someone who unsubscribes after approval is skipped, not emailed and not counted as failed', async () => {
    await addContact('stay@subs.test');
    const leaving = await addContact('leaving@subs.test');
    const id = await makeDraft();
    await newsletter.approveAndPublish({ id, userId: ids.editor });
    await subscribers.unsubscribe(leaving.unsubscribe_token);
    await newsletter.sendIssue(id, { intervalMs: 0 });
    expect(sent.map((e) => e.to)).toEqual(['stay@subs.test']);
    expect((await rowsFor(id)).map((r) => [r.to_address, r.status])).toEqual([['leaving@subs.test', 'skipped'], ['stay@subs.test', 'sent']]);
  });

  it('failed sends are marked failed; Retry failed sends them again (guarded, audited), only to people still subscribed', async () => {
    await addContact('one@subs.test');
    await addContact('two@subs.test');
    const id = await makeDraft();
    await newsletter.approveAndPublish({ id, userId: ids.editor });
    failNext = 2;
    await newsletter.sendIssue(id, { intervalMs: 0 });
    expect((await rowsFor(id)).map((r) => r.status)).toEqual(['failed', 'failed']);
    expect((await query('SELECT status FROM newsletter WHERE newsletter_id = $1', [id])).rows[0].status).toBe('approved');
    const page = await get(`/admin/newsletters/${id}`);
    expect(page.text).toContain('Retry failed (2)');
    expect((await get(`/admin/newsletters/${id}`, 'viewer')).text).not.toContain('/retry-failed');

    await query(`UPDATE contact SET unsubscribed_at = now() WHERE email = 'two@subs.test'`);
    expect((await post(`/admin/newsletters/${id}/retry-failed`, {}, 'viewer')).status).toBe(403);
    expect((await post(`/admin/newsletters/${id}/retry-failed`, {}, 'editor', { token: false })).status).toBe(403);
    expect((await post(`/admin/newsletters/${id}/retry-failed`)).status).toBe(303);
    await settle(id);
    expect((await rowsFor(id)).map((r) => [r.to_address, r.status])).toEqual([['one@subs.test', 'sent'], ['two@subs.test', 'failed']]);
    expect(sent.map((e) => e.to)).toEqual(['one@subs.test']);
    expect((await audits('newsletter_retry')).at(-1)).toMatchObject({ user_id: ids.editor, record_id: String(id), details: { rows: 1, waiting: 0 } });
  });

  it('NEWSLETTER_SEND_ENABLED unset (the default): approving queues the rows but emails nobody; switching it on and Resume sends them', async () => {
    await addContact('quiet1@subs.test');
    await addContact('quiet2@subs.test');
    const id = await makeDraft();
    const before = process.env.NEWSLETTER_SEND_ENABLED;
    try {
      for (const off of ['', 'false', 'TRUE', '1']) {
        process.env.NEWSLETTER_SEND_ENABLED = off;
        expect(newsletter.sendEnabled()).toBe(false);
      }
      delete process.env.NEWSLETTER_SEND_ENABLED;
      const res = await post(`/admin/newsletters/${id}/publish`);
      expect(res.status).toBe(303);
      await pause();
      expect((await rowsFor(id)).map((r) => r.status)).toEqual(['approved', 'approved']);
      expect(await newsletter.sendIssue(id, { intervalMs: 0 })).toMatchObject({ sent: 0, disabled: true });
      expect(sent).toEqual([]);
      const page = await get(`/admin/newsletters/${id}`);
      expect(page.text).toContain('queued but not sent');
      expect(page.text).toContain('Email sending is switched off on this server');
      expect(page.text).not.toContain('/retry-failed');
      // A hand-made POST to Resume doesn't send either.
      expect((await post(`/admin/newsletters/${id}/retry-failed`)).status).toBe(303);
      await pause();
      expect(sent).toEqual([]);
    } finally {
      process.env.NEWSLETTER_SEND_ENABLED = before;
    }
    // Switched on: Resume sends what was queued, once each.
    expect((await post(`/admin/newsletters/${id}/retry-failed`)).status).toBe(303);
    await settle(id);
    expect((await rowsFor(id)).map((r) => r.status)).toEqual(['sent', 'sent']);
    expect(sent.map((e) => e.to).sort()).toEqual(['quiet1@subs.test', 'quiet2@subs.test']);
  });

  it('a send stopped by a restart: waiting rows show "Resume sending", which sends each once', async () => {
    await addContact('three@subs.test');
    await addContact('four@subs.test');
    const id = await makeDraft();
    // Approved but never sent, as if the server restarted before the sender ran.
    await newsletter.approveAndPublish({ id, userId: ids.editor });
    const page = await get(`/admin/newsletters/${id}`);
    expect(page.text).toContain('Resume sending');
    expect(page.text).not.toContain('Retry failed (');
    expect((await post(`/admin/newsletters/${id}/retry-failed`)).status).toBe(303);
    await settle(id);
    expect((await rowsFor(id)).map((r) => r.status)).toEqual(['sent', 'sent']);
    expect(sent.map((e) => e.to).sort()).toEqual(['four@subs.test', 'three@subs.test']);
    expect((await audits('newsletter_retry')).at(-1)).toMatchObject({ details: { rows: 0, waiting: 2 } });
  });

  it('the unsubscribe link: GET only asks, POST unsubscribes, and that person gets no row for the next issue', async () => {
    const c = await addContact('bye@subs.test');
    const link = `/news/unsubscribe/${c.unsubscribe_token}`;
    const ask = await pub(link);
    expect(ask.status).toBe(200);
    expect(ask.text).toContain('bye@subs.test');
    expect(ask.text).toContain(`action="${link}"`);
    expect((await query(`SELECT unsubscribed_at FROM contact WHERE contact_id = $1`, [c.contact_id])).rows[0].unsubscribed_at).toBeNull();

    // An email app's one-click unsubscribe (RFC 8058) posts this body.
    const done = await pubPost(link, { 'List-Unsubscribe': 'One-Click' });
    expect(done.status).toBe(200);
    expect(done.text).toContain('won’t get any more newsletter emails');
    expect((await query(`SELECT unsubscribed_at FROM contact WHERE contact_id = $1`, [c.contact_id])).rows[0].unsubscribed_at).toBeTruthy();
    expect((await pubPost(link)).status).toBe(200);                       // twice is fine
    expect((await pub(link)).text).toContain('already unsubscribed');
    expect((await pub(`/news/unsubscribe/${uuid()}`)).status).toBe(404);
    expect((await pub('/news/unsubscribe/not-a-token')).status).toBe(404);

    await addContact('other@subs.test');
    const id = await makeDraft();
    await newsletter.approveAndPublish({ id, userId: ids.editor });
    expect((await rowsFor(id)).map((r) => r.to_address)).toEqual(['other@subs.test']);
  });

  it('signup: needs the consent tick, never reveals who is on the list, honeypot, cross-site refused, rate-limited', async () => {
    const page = await pub('/news');
    expect(page.status).toBe(200);
    expect(page.text).toContain('id="newsletter-signup"');
    expect(page.text).toContain('action="/news/subscribe"');

    const noTick = await pubPost('/news/subscribe', { email: 'new@subs.test' });
    expect(noTick.status).toBe(422);
    expect(noTick.text).toContain('Tick the box');
    expect((await query(`SELECT 1 FROM contact WHERE email = 'new@subs.test'`)).rowCount).toBe(0);

    const bad = await pubPost('/news/subscribe', { email: 'not-an-email', consent: 'yes' });
    expect(bad.status).toBe(422);

    const ok = await pubPost('/news/subscribe', { email: 'New@Subs.test', first_name: 'Gary', consent: 'yes' });
    expect(ok.status).toBe(303);
    expect(ok.headers.location).toBe('/news?subscribed=1#newsletter-signup');
    const { rows: [c] } = await query(`SELECT newsletter_opt_in, newsletter_source, first_name, consent_at FROM contact WHERE email = 'new@subs.test'`);
    expect(c).toMatchObject({ newsletter_opt_in: true, newsletter_source: 'signup', first_name: 'Gary' });
    expect(c.consent_at).toBeTruthy();
    // Signing up again: same answer, nothing revealed.
    const again = await pubPost('/news/subscribe', { email: 'new@subs.test', consent: 'yes' });
    expect([again.status, again.headers.location]).toEqual([ok.status, ok.headers.location]);
    expect((await pub('/news?subscribed=1')).text).toContain('You’re signed up');

    // Someone who unsubscribed can sign themselves up again.
    await query(`UPDATE contact SET unsubscribed_at = now() WHERE email = 'new@subs.test'`);
    await pubPost('/news/subscribe', { email: 'new@subs.test', consent: 'yes' });
    expect((await query(`SELECT unsubscribed_at FROM contact WHERE email = 'new@subs.test'`)).rows[0].unsubscribed_at).toBeNull();

    // Honeypot filled in: the same thank-you, nothing saved.
    const bot = await pubPost('/news/subscribe', { email: 'bot@subs.test', consent: 'yes', website: 'http://spam.example' });
    expect(bot.status).toBe(303);
    expect((await query(`SELECT 1 FROM contact WHERE email = 'bot@subs.test'`)).rowCount).toBe(0);

    const cross = await request(app).post('/news/subscribe').set('Host', HOST).set('X-Forwarded-For', ip())
      .set('Sec-Fetch-Site', 'cross-site').type('form').send({ email: 'x@subs.test', consent: 'yes' });
    expect(cross.status).toBe(403);

    // Ten tries an hour from one address, then 429.
    const from = '198.51.100.77';
    for (let i = 0; i < 10; i += 1) expect((await pubPost('/news/subscribe', { email: `rl${i}@subs.test`, consent: 'yes' }, from)).status).toBe(303);
    expect((await pubPost('/news/subscribe', { email: 'rl10@subs.test', consent: 'yes' }, from)).status).toBe(429);
  });

  it('the footer of every public page has the signup form', async () => {
    const res = await pub('/about');
    expect(res.status).toBe(200);
    expect(res.text).toMatch(/<form class="site-footer-signup" method="post" action="\/news\/subscribe"/);
    expect(res.text).toContain('name="consent" value="yes" required');
  });

  it('admin subscribers: viewer reads only; editor adds (tick required) and unsubscribes; staff cannot re-add an unsubscribed person; all audited', async () => {
    await addContact('listed@subs.test');
    await addContact('gone@subs.test', { unsubscribed: true });
    const asViewer = await get('/admin/newsletters/subscribers', 'viewer');
    expect(asViewer.status).toBe(200);
    expect(asViewer.text).toContain('listed@subs.test');
    expect(asViewer.text).toContain('gone@subs.test');
    expect(asViewer.text).not.toContain('method="post" action="/admin/newsletters/subscribers');
    expect(asViewer.text).not.toContain('subscribers.csv');
    expect((await post('/admin/newsletters/subscribers', { email: 'v@subs.test', asked: 'yes' }, 'viewer')).status).toBe(403);

    expect((await post('/admin/newsletters/subscribers', { email: 'staffadd@subs.test' })).status).toBe(422);          // no tick
    expect((await post('/admin/newsletters/subscribers', { email: 'staffadd@subs.test', asked: 'yes' }, 'editor', { token: false })).status).toBe(403);
    expect((await post('/admin/newsletters/subscribers', { email: 'staffadd@subs.test', first_name: 'Ana', asked: 'yes' })).status).toBe(303);
    const { rows: [added] } = await query(`SELECT contact_id, newsletter_source, newsletter_opt_in FROM contact WHERE email = 'staffadd@subs.test'`);
    expect(added).toMatchObject({ newsletter_source: 'staff', newsletter_opt_in: true });
    expect((await audits('subscriber_add')).at(-1)).toMatchObject({ user_id: ids.editor, record_id: String(added.contact_id) });

    const readd = await post('/admin/newsletters/subscribers', { email: 'gone@subs.test', asked: 'yes' });
    expect(readd.status).toBe(409);
    expect((await query(`SELECT unsubscribed_at FROM contact WHERE email = 'gone@subs.test'`)).rows[0].unsubscribed_at).toBeTruthy();

    expect((await post(`/admin/newsletters/subscribers/${added.contact_id}/unsubscribe`)).status).toBe(303);
    expect((await query(`SELECT unsubscribed_at FROM contact WHERE contact_id = $1`, [added.contact_id])).rows[0].unsubscribed_at).toBeTruthy();
    expect((await audits('subscriber_unsub')).at(-1)).toMatchObject({ user_id: ids.editor, record_id: String(added.contact_id) });
  });

  it('CSV export: admin only, current subscribers only, audited', async () => {
    await addContact('csv@subs.test');
    await addContact('csvgone@subs.test', { unsubscribed: true });
    expect((await get('/admin/newsletters/subscribers.csv', 'editor')).status).toBe(403);
    expect((await get('/admin/newsletters/subscribers.csv', 'viewer')).status).toBe(403);
    const before = (await audits('subscriber_export')).length;
    const res = await get('/admin/newsletters/subscribers.csv', 'admin');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/csv/);
    expect(res.text).toContain('csv@subs.test');
    expect(res.text).not.toContain('csvgone@subs.test');
    expect(await audits('subscriber_export')).toHaveLength(before + 1);
    expect((await get('/admin/newsletters/subscribers', 'admin')).text).toContain('subscribers.csv');
  });

  it('the inquiry form newsletter checkbox records where the person joined', async () => {
    const { saveInquiry } = await import('../donor-site/db/inquiries.js');
    const saved = await saveInquiry({
      email: 'asker@subs.test', first_name: 'Asha', inquiryType: 'donor', contact_kind: 'individual', country: 'US',
      newsletter_opt_in: true, pillar: [], support: [], message: 'Hello', source_page: '/contact',
    });
    expect(saved.inquiryId).toBeTruthy();
    expect((await query(`SELECT newsletter_source, newsletter_opt_in FROM contact WHERE email = 'asker@subs.test'`)).rows[0])
      .toEqual({ newsletter_source: 'inquiry', newsletter_opt_in: true });
  });

  it('migration 006 is safe to run twice and leaves what srca-website-schema.sql has', async () => {
    const sql = fs.readFileSync(path.join(__dirname, '..', 'db', 'migrations', '006_newsletter_email.sql'), 'utf8');
    await query(sql);
    await query(sql);
    const { rows: [idx] } = await query(`SELECT indexdef FROM pg_indexes WHERE indexname = 'email_log_newsletter_once'`);
    expect(idx.indexdef).toMatch(/UNIQUE INDEX email_log_newsletter_once ON public\.email_log USING btree \(newsletter_id, contact_id\) WHERE \(\(template\)::text = 'newsletter'::text\)/);
    const checks = (await query(
      `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
       WHERE conname IN ('email_log_status_check', 'contact_newsletter_source_check') ORDER BY conname`)).rows;
    expect(checks.map((c) => c.conname)).toEqual(['contact_newsletter_source_check', 'email_log_status_check']);
    expect(checks[1].def).toContain("'skipped'");
  });
});
