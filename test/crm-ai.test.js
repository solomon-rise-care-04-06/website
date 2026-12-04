// CRM AI (lib/crm-ai.js, lib/crm-mail.js, routes/admin-inquiries.js): what
// goes into the prompts, triage stored and overridden, owner emails, reply
// drafts that never send without the click, the AI being down, permissions,
// CSRF/origin, and the accuracy script on the fake driver.
import fs from 'fs';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { describeDb } from './helpers/db.js';
import app from '../app.js';
import poolModule from '../db/pool.js';
import staffSession from './helpers/staff-session.js';
import { createRequire } from 'module';
import accuracy from '../scripts/triage-accuracy.js';

// The app loads lib/ with Node's require; the test must use the same copies,
// or setAiFactory / setSender would change a different instance.
const require = createRequire(import.meta.url);
const crmAi = require('../lib/crm-ai.js');
const mail = require('../lib/crm-mail.js');
const aiLib = require('../lib/ai.js');
const { pool, query } = poolModule;
const { createStaffSession } = staffSession;
const { createAi } = aiLib;
const SECRET = process.env.SESSION_SECRET;
const HOST = 'crmai.test';
const ORIGIN = `http://${HOST}`;

const NAME = ['Maya', 'Crmai'];
const EMAIL = 'maya.crmai@example.org';
const PHONE = '+677 749 1234';
const MESSAGE = `Hi, I'm Maya Crmai from the foundation. Our foundation funds water tanks; email me at ${EMAIL} or call 749 1234.`;
const PILLARS = [{ slug: 'education', name: 'Education' }, { slug: 'basic-needs', name: 'Basic Needs' }, { slug: 'job-creation', name: 'Job Creation' }];

// ---------------------------------------------------------------------------
// Pure: prompts and parsing
// ---------------------------------------------------------------------------
describe('prompts', () => {
  const inp = { inquiryType: 'funder', organization: 'Pacific Hope Foundation', role: 'Program officer', region: 'California, US', message: MESSAGE, names: NAME };
  const staff = [{ user_id: 4, full_name: 'Secret Staffname', email: 'staff@example.org', role: 'editor', focus: ['Basic Needs'] }];

  it('triage: scrubbed message, type, organization, role, region, staff role and focus; no name, email or phone', () => {
    const { system, prompt } = crmAi.buildTriagePrompt(inp, { staff, pillars: PILLARS });
    const all = `${system}\n${prompt}`;
    expect(prompt).toContain('Type chosen by the submitter: funder');
    expect(prompt).toContain('Organization: Pacific Hope Foundation');
    expect(prompt).toContain('Role: Program officer');
    expect(prompt).toContain('Region: California, US');
    expect(prompt).toContain('- Staff 4: role editor; pillar focus: Basic Needs');
    expect(prompt).toContain("Hi, I'm [name] [name] from the foundation.");
    expect(prompt).toContain('email me at [email] or call [phone].');
    for (const secret of ['Maya', 'Crmai', EMAIL, '749 1234', 'Secret Staffname', 'staff@example.org']) expect(all).not.toContain(secret);
  });

  it('draft reply: same data plus the SRCA description; no name, email or phone', () => {
    const { system, prompt } = crmAi.buildReplyPrompt(inp);
    expect(system).toContain(crmAi.SRCA_DESCRIPTION);
    expect(system).toMatch(/Do not invent facts, figures, amounts, dates/);
    expect(system).toMatch(/Make no promises/);
    for (const secret of ['Maya', 'Crmai', EMAIL, '749 1234']) expect(`${system}\n${prompt}`).not.toContain(secret);
    expect(prompt).toContain('[email]');
  });

  it('parses only valid triage JSON, drops unknown owners and pillars', () => {
    const ctx = { staffIds: [4], pillarSlugs: ['education', 'basic-needs'] };
    expect(crmAi.parseTriage('not json', ctx)).toBeNull();
    expect(crmAi.parseTriage('{"type":"alien","pillars":[],"value":"low","spam":false}', ctx)).toBeNull();
    expect(crmAi.parseTriage('```json\n{"type":"funder","pillars":["basic-needs","mars"],"value":"high","spam":false,"owner_id":99,"confidence":0.9}\n```', ctx))
      .toMatchObject({ type: 'funder', pillars: ['basic-needs'], value: 'high', spam: false, ownerId: null, confidence: 0.9 });
  });

  it('flags numbers in a draft that are not in the message', () => {
    expect(crmAi.unknownNumbers('We can fund 4 tanks by 2027.', { message: 'Do you have tanks?' })).toEqual(['4', '2027']);
    expect(crmAi.unknownNumbers('Thanks for the $500.', { message: 'Here is $500' })).toEqual([]);
  });

  it('accuracy script (fake driver) writes per-field accuracy, a type confusion table and every miss', async () => {
    const { inquiries } = JSON.parse(fs.readFileSync(accuracy.FIXTURE, 'utf8'));
    expect(inquiries.length).toBeGreaterThanOrEqual(30);
    expect(new Set(inquiries.map((f) => f.expected.type)).size).toBe(6);
    expect(new Set(inquiries.flatMap((f) => f.expected.pillars))).toEqual(new Set(['education', 'basic-needs', 'job-creation']));
    expect(new Set(inquiries.map((f) => f.expected.value))).toEqual(new Set(['low', 'medium', 'high']));
    expect(inquiries.filter((f) => f.expected.spam).length).toBeGreaterThanOrEqual(4);
    const usage = accuracy.newUsage();
    const run = await accuracy.runAccuracy({ ai: accuracy.makeCountingAi(usage), fixtures: inquiries, usage, date: new Date('2026-12-03T00:00:00Z') });
    expect(run.markdown).toContain('on **2026-12-03** with driver **fake**, model **fake-model**');
    for (const h of ['## Accuracy per field', '## Type: confusion table', '## Every miss', '## Cost']) expect(run.markdown).toContain(h);
    expect(usage.calls).toBe(inquiries.length);
    expect(run.misses.length).toBe(Object.values(run.score).reduce((n, right) => n + (inquiries.length - right), 0));
  });
});

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------
describeDb('/admin/inquiries AI and email', () => {
  const s = {};
  const ids = {};
  const sent = [];
  const prompts = [];
  let orgId;

  const get = (p, who = 'editor') => request(app).get(p).set('Host', HOST).set('Cookie', s[who].cookie);
  const post = (p, form = {}, who = 'editor') => request(app).post(p).set('Host', HOST).set('Origin', ORIGIN)
    .set('Cookie', s[who].cookie).type('form').send({ _csrf: s[who].csrf, ...form });
  const url = (rest = '') => `/admin/inquiries/${ids.inquiry}${rest}`;
  const capturingAi = (opts = {}) => () => {
    const ai = createAi({ driver: 'fake', onCall: aiLib.logAiCall, ...opts });
    return { ...ai, complete: async (args) => { prompts.push(args); return ai.complete(args); } };
  };
  const okSender = async (e) => { sent.push(e); return `test-${sent.length}`; };
  const emails = async (template) => (await query(
    `SELECT * FROM email_log WHERE inquiry_id = $1 AND template = $2 ORDER BY email_id`, [ids.inquiry, template])).rows;

  beforeAll(async () => {
    for (const [email, name, role] of [['crmai-admin@example.org', 'Crmai Admin', 'admin'], ['crmai-viewer@example.org', 'Crmai Viewer', 'viewer']]) {
      await query(`INSERT INTO app_user (email, full_name, role) VALUES ($1, $2, $3) ON CONFLICT (email) DO NOTHING`, [email, name, role]);
    }
    const { rows: [u] } = await query(`SELECT
      (SELECT user_id FROM app_user WHERE email = 'crmai-admin@example.org') AS admin,
      (SELECT user_id FROM app_user WHERE email = 'crmai-viewer@example.org') AS viewer,
      (SELECT user_id FROM app_user WHERE email = 'editor@example.org') AS editor`);
    Object.assign(ids, u);
    for (const role of ['admin', 'editor', 'viewer']) {
      const made = await createStaffSession(pool, { id: ids[role], role }, SECRET);
      s[role] = { cookie: made.cookie, csrf: made.csrf };
    }
    orgId = (await query(`INSERT INTO organization (name, country_code) VALUES ('Kesa Water Foundation', 'US') RETURNING org_id`)).rows[0].org_id;
    ids.contact = (await query(
      `INSERT INTO contact (email, first_name, last_name, phone, org_id, role_title, country_code, state_region, consent_to_contact, consent_at)
       VALUES ($1, $2, $3, $4, $5, 'Program officer', 'US', 'California', true, now()) RETURNING contact_id`,
      [EMAIL, ...NAME, PHONE, orgId])).rows[0].contact_id;
    ids.inquiry = (await query(
      `INSERT INTO inquiry (contact_id, inquiry_type, message, source_page, submitted_at) VALUES ($1, 'donor', $2, '/get-involved', now() - interval '9 days') RETURNING inquiry_id`,
      [ids.contact, MESSAGE])).rows[0].inquiry_id;
    await query(`INSERT INTO inquiry_pillar SELECT $1, pillar_id FROM pillar WHERE slug = 'education'`, [ids.inquiry]);
  });
  afterEach(() => { crmAi.setAiFactory(null); mail.setSender(null); });
  afterAll(async () => {
    await query(`DELETE FROM email_log WHERE inquiry_id = $1 OR contact_id = $2`, [ids.inquiry, ids.contact]);
    await query(`DELETE FROM inquiry WHERE contact_id = $1`, [ids.contact]);
    await query(`DELETE FROM contact WHERE contact_id = $1`, [ids.contact]);
    await query(`DELETE FROM organization WHERE org_id = $1`, [orgId]);
    await query(`DELETE FROM staff_pillar_focus`);
  });

  it('AI down: the inquiry stays untriaged and the page says so; a draft is refused without sending', async () => {
    crmAi.setAiFactory(() => createAi({ driver: 'fake', failFeatures: 'all' }));
    mail.setSender(okSender);
    const res = await post(url('/triage'));
    expect(res.status).toBe(303);
    const { rows: [t] } = await query(`SELECT status, suggested_type FROM ai_triage WHERE inquiry_id = $1`, [ids.inquiry]);
    expect(t).toEqual({ status: 'failed', suggested_type: null });
    const page = await get(url());
    expect(page.text).toContain('The AI is unavailable right now, so nothing was triaged.');
    expect(page.text).toContain('Untriaged: the AI was unavailable');
    expect((await query(`SELECT inquiry_type FROM inquiry WHERE inquiry_id = $1`, [ids.inquiry])).rows[0].inquiry_type).toBe('donor');
    const { rows: [log] } = await query(`SELECT status FROM ai_call_log WHERE feature = 'triage' ORDER BY call_id DESC LIMIT 1`);
    expect(log.status).toBe('error');

    expect((await post(url('/reply/draft'))).status).toBe(303);
    expect((await get(url())).text).toContain('no draft was written');
    expect(await emails('reply')).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('triage: the prompt carries no name, email or phone; stored with the call and its cost row', async () => {
    await query(`INSERT INTO staff_pillar_focus SELECT $1, pillar_id FROM pillar WHERE slug = 'basic-needs'`, [ids.editor]);
    crmAi.setAiFactory(capturingAi());
    const before = (await query(`SELECT count(*)::int AS n FROM ai_call_log WHERE feature = 'triage'`)).rows[0].n;
    expect((await post(url('/triage'))).status).toBe(303);
    const p = prompts.at(-1);
    expect(p.feature).toBe('triage');
    for (const secret of [...NAME, EMAIL, '749 1234', PHONE]) expect(`${p.system}\n${p.prompt}`).not.toContain(secret);
    expect(p.prompt).toContain('Organization: Kesa Water Foundation');
    expect(p.prompt).toContain(`- Staff ${ids.editor}: role editor; pillar focus: Basic Needs`);
    expect(p.prompt).not.toContain('editor@example.org');
    expect(p.prompt).not.toContain('Test Editor');

    const t = await crmAi.getTriage(ids.inquiry);
    expect(t).toMatchObject({ status: 'ok', suggested_type: 'donor', suggested_value: 'high', spam_flag: false });
    expect(t.suggested_pillars).toEqual(['basic-needs']);
    expect(t.call_id).not.toBeNull();
    expect((await query(`SELECT count(*)::int AS n FROM ai_call_log WHERE feature = 'triage'`)).rows[0].n).toBe(before + 1);
    const page = await get(url());
    expect(page.text).toContain('AI triage done.');
    expect(page.text).toContain('>Accept<span class="srca-visually-hidden"> type</span>');
  });

  it('change writes an ai_override row (field, AI value, staff value, who); accept doesn\'t; the list shows the override rate', async () => {
    expect((await post(url('/triage/type'), { decision: 'change', value: 'funder' })).status).toBe(303);
    const { rows: [o] } = await query(`SELECT field_name, ai_value, staff_value, staff_id, created_at FROM ai_override WHERE inquiry_id = $1`, [ids.inquiry]);
    expect(o).toMatchObject({ field_name: 'type', ai_value: 'donor', staff_value: 'funder', staff_id: ids.editor });
    expect(o.created_at).toBeTruthy();
    expect((await query(`SELECT inquiry_type FROM inquiry WHERE inquiry_id = $1`, [ids.inquiry])).rows[0].inquiry_type).toBe('funder');

    expect((await post(url('/triage/pillars'), { decision: 'accept' })).status).toBe(303);
    expect((await query(`SELECT p.slug FROM inquiry_pillar ip JOIN pillar p USING (pillar_id) WHERE ip.inquiry_id = $1`, [ids.inquiry])).rows.map((r) => r.slug)).toEqual(['basic-needs']);
    // "Change" to the same value as the AI counts as accepting it.
    expect((await post(url('/triage/value'), { decision: 'change', value: 'high' })).status).toBe(303);
    expect((await query(`SELECT count(*)::int AS n FROM ai_override WHERE inquiry_id = $1`, [ids.inquiry])).rows[0].n).toBe(1);
    const { decisions } = await crmAi.getTriage(ids.inquiry);
    expect(decisions.type).toMatchObject({ decision: 'changed', ai_value: 'donor', staff_value: 'funder', by: ids.editor });
    expect(decisions.pillars.decision).toBe('accepted');
    expect((await query(`SELECT action FROM audit_log WHERE user_id = $1 AND table_name = 'ai_triage' ORDER BY audit_id DESC LIMIT 1`, [ids.editor])).rows[0].action).toBe('crm_ai_accept');

    const rate = await crmAi.overrideRate();
    expect(rate.decided).toBeGreaterThanOrEqual(3);
    const list = (await get('/admin/inquiries')).text;
    expect(list).toMatch(/<details class="crm-ai-summary" id="ai-rate">\s*<summary>AI suggestions summary<\/summary>/);
    expect(list).toMatch(/Staff changed \d+ of the \d+ suggestions they reviewed \(\d+%\)/);
    expect((await post(url('/triage/pillars'), { decision: 'change' })).status).toBe(400); // no pillar ticked
  });

  it('owner: accepting the suggested owner emails them once; saving again doesn\'t; no email when you assign yourself', async () => {
    mail.setSender(okSender);
    await query(`UPDATE contact SET owner_user_id = NULL WHERE contact_id = $1`, [ids.contact]);
    await query(`UPDATE ai_triage SET suggested_owner_id = $2, decisions = decisions - 'owner' WHERE inquiry_id = $1`, [ids.inquiry, ids.editor]);
    const res = await post(url('/triage/owner'), { decision: 'accept' }, 'admin');
    expect(res.status).toBe(303);
    expect((await query(`SELECT owner_user_id FROM contact WHERE contact_id = $1`, [ids.contact])).rows[0].owner_user_id).toBe(ids.editor);
    expect(sent).toHaveLength(1);
    const e = sent[0];
    expect(e.to).toBe('editor@example.org');
    expect(e.subject).toBe("You've been assigned: Maya Crmai (Funding)");
    expect(e.body).toContain(`${ORIGIN}/admin/inquiries/${ids.inquiry}`);
    expect(e.body).toContain('Crmai Admin made you the owner');
    for (const secret of [EMAIL, '749 1234', 'water tanks']) expect(e.body).not.toContain(secret);
    const logged = await emails('owner_assigned');
    expect(logged).toHaveLength(1);
    expect(logged[0]).toMatchObject({ status: 'sent', to_address: 'editor@example.org', sent_by: ids.admin, ses_message_id: 'test-1' });
    expect((await get(url(), 'admin')).text).toContain('The new owner was emailed.');

    // Same owner again: nothing changes, nothing sent.
    await post(url('/contact'), { status: 'new', owner: String(ids.editor) }, 'admin');
    expect(sent).toHaveLength(1);
    // Assigning yourself: saved, no email.
    expect((await post(url('/contact'), { status: 'new', owner: String(ids.admin) }, 'admin')).status).toBe(303);
    expect((await query(`SELECT owner_user_id FROM contact WHERE contact_id = $1`, [ids.contact])).rows[0].owner_user_id).toBe(ids.admin);
    expect(sent).toHaveLength(1);
    expect(await emails('owner_assigned')).toHaveLength(1);
  });

  it('a failed owner email doesn\'t block the save; the record says "Couldn\'t email the owner"', async () => {
    mail.setSender(async () => undefined);
    const res = await post(url('/contact'), { status: 'contacted', owner: String(ids.editor) }, 'admin');
    expect(res.status).toBe(303);
    expect((await query(`SELECT status, owner_user_id FROM contact WHERE contact_id = $1`, [ids.contact])).rows[0]).toEqual({ status: 'contacted', owner_user_id: ids.editor });
    expect((await emails('owner_assigned')).at(-1).status).toBe('failed');
    const page = await get(url(), 'admin');
    expect(page.text).toContain('Saved: status and owner changed. Couldn’t email the owner.');
    expect(page.text).toContain('Couldn’t email the owner (editor@example.org)');
  });

  it('reply: Draft and Save never send; only Send does, and it sets first_response_at', async () => {
    mail.setSender(okSender);
    const sentBefore = sent.length;
    crmAi.setAiFactory(capturingAi());
    expect((await post(url('/reply/draft'))).status).toBe(303);
    const p = prompts.at(-1);
    expect(p.feature).toBe('draft_reply');
    for (const secret of [...NAME, EMAIL, '749 1234']) expect(`${p.system}\n${p.prompt}`).not.toContain(secret);
    let [draft] = await emails('reply');
    expect(draft).toMatchObject({ status: 'draft', ai_drafted: true, to_address: EMAIL, sent_at: null });
    expect(draft.body_text).toMatch(/^Hello Maya,\n\n/);
    expect(draft.body_text).toMatch(/Kind regards,\nTest Editor\nSolomon Rise and Care$/);
    const page = await get(url());
    expect(page.text).toContain('Draft written. Edit it, then Send or Copy. Nothing has been sent.');
    expect(page.text).toContain('Hello Maya,');

    expect((await post(url('/reply/save'), { subject: 'About your water tanks', body: 'Hello Maya,\n\nEdited text.' })).status).toBe(303);
    [draft] = await emails('reply');
    expect(draft).toMatchObject({ status: 'draft', subject: 'About your water tanks', body_text: 'Hello Maya,\n\nEdited text.', ai_drafted: true });
    expect(sent.length).toBe(sentBefore);
    expect((await query(`SELECT first_response_at FROM inquiry WHERE inquiry_id = $1`, [ids.inquiry])).rows[0].first_response_at).toBeNull();
    // The draft isn't in the timeline as an email.
    expect((await get(url())).text).not.toContain('Reply: About your water tanks');

    const res = await post(url('/reply/send'), { subject: 'About your water tanks', body: 'Hello Maya,\n\nEdited and sent.' });
    expect(res.status).toBe(303);
    expect(sent.length).toBe(sentBefore + 1);
    expect(sent.at(-1)).toMatchObject({ to: EMAIL, subject: 'About your water tanks', body: 'Hello Maya,\n\nEdited and sent.' });
    const rows = await emails('reply');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: 'sent', sent_by: ids.editor, approved_by: ids.editor });
    expect((await query(`SELECT first_response_at FROM inquiry WHERE inquiry_id = $1`, [ids.inquiry])).rows[0].first_response_at).not.toBeNull();
    const after = await get(url());
    expect(after.text).toContain(`Reply sent to ${EMAIL}. Marked as responded.`);
    expect(after.text).toContain('Reply: About your water tanks');
  });

  it('a failed send keeps the text and doesn\'t mark it responded', async () => {
    await query(`UPDATE inquiry SET first_response_at = NULL WHERE inquiry_id = $1`, [ids.inquiry]);
    mail.setSender(async () => undefined);
    const res = await post(url('/reply/send'), { subject: 'Again', body: 'Second try.' });
    expect(res.status).toBe(400);
    expect(res.text).toContain('Couldn’t send the reply.');
    expect(res.text).toContain('Second try.');
    expect((await emails('reply')).at(-1)).toMatchObject({ status: 'failed', body_text: 'Second try.' });
    expect((await query(`SELECT first_response_at FROM inquiry WHERE inquiry_id = $1`, [ids.inquiry])).rows[0].first_response_at).toBeNull();
    expect((await post(url('/reply/send'), { body: '  ' })).status).toBe(400);
  });

  it('viewers can\'t triage, decide, draft, save or send', async () => {
    mail.setSender(okSender);
    const sentBefore = sent.length;
    const page = await get(url(), 'viewer');
    expect(page.status).toBe(200);
    expect(page.text).not.toContain('Run triage');
    expect(page.text).not.toContain('Draft a reply');
    for (const [p, form] of [['/triage', {}], ['/triage/type', { decision: 'accept' }], ['/reply/draft', {}], ['/reply/save', { body: 'x' }], ['/reply/send', { body: 'x' }]]) {
      expect((await post(url(p), form, 'viewer')).status).toBe(403);
    }
    expect((await post('/admin/inquiries/staff-focus', {}, 'editor')).status).toBe(403);
    expect(sent.length).toBe(sentBefore);
  });

  it('POSTs without the CSRF token or from another origin are refused', async () => {
    mail.setSender(okSender);
    const sentBefore = sent.length;
    for (const p of ['/triage', '/reply/send', '/triage/type']) {
      const noToken = await request(app).post(url(p)).set('Host', HOST).set('Origin', ORIGIN).set('Cookie', s.editor.cookie).type('form').send({ body: 'x', decision: 'accept' });
      expect(noToken.status).toBe(403);
      const evil = await request(app).post(url(p)).set('Host', HOST).set('Origin', 'https://evil.example').set('Cookie', s.editor.cookie).type('form').send({ _csrf: s.editor.csrf, body: 'x', decision: 'accept' });
      expect(evil.status).toBe(403);
    }
    expect(sent.length).toBe(sentBefore);
  });

  it('admins set pillar focus; it reaches the next triage prompt', async () => {
    const settings = '<details class="crm-focus-settings" id="focus-title"';
    const admin = await get('/admin/inquiries', 'admin');
    expect(admin.text).toContain(`${settings}>`);
    expect(admin.text).toContain('<summary>AI owner suggestion settings</summary>');
    const res = await post('/admin/inquiries/staff-focus', { [`focus_${ids.editor}`]: ['education', 'job-creation'], [`focus_${ids.viewer}`]: 'not-a-pillar' }, 'admin');
    expect(res.status).toBe(303);
    expect(res.headers.location).toBe('/admin/inquiries#focus-title');
    const staff = await crmAi.loadStaff();
    expect(staff.find((x) => x.user_id === ids.editor).focus).toEqual(['Education', 'Job Creation']);
    expect(staff.find((x) => x.user_id === ids.viewer).focus).toEqual([]);
    const saved = await get('/admin/inquiries', 'admin');
    expect(saved.text).toContain(`${settings} open>`);
    expect(saved.text).toContain('Pillar focus saved.');
    expect((await get('/admin/inquiries', 'editor')).text).not.toContain('AI owner suggestion settings');
  });

  it('background triage (after the public form) runs without a request', async () => {
    await query(`DELETE FROM ai_triage WHERE inquiry_id = $1`, [ids.inquiry]);
    crmAi.triageInBackground(ids.inquiry);
    let t = null;
    for (let k = 0; k < 40 && !t; k++) {
      await new Promise((r) => setTimeout(r, 50));
      t = await crmAi.getTriage(ids.inquiry);
    }
    expect(t).toMatchObject({ status: 'ok' });
  });
});
