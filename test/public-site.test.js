// The public site's text and lists, editable from the admin (migration 010,
// lib/public-blocks.js, lib/public-site.js, lib/site-uploads.js,
// routes/admin-public-site.js, routes/site-media.js, donor-site hooks).
// Checks:
//  - page text: published text replaces the built-in text (escaped), the
//    built-in text stays when nothing is published, the <span> wrapper never
//    reaches the browser, the 60 s cache holds and is cleared on publish;
//  - every donor page renders exactly its built-in HTML when nothing is shown;
//  - uploads: wrong type, too big, PDFs with scripts, cut-off PDFs refused;
//    photos come out 600x600 and under 200 KB;
//  - team, partners, documents: viewer reads only, field gets nothing,
//    editor and admin create/edit/hide/delete, CSRF and origin checked,
//    audit rows written, delete only for hidden unreferenced rows;
//  - About, Contact and Accountability render from the tables, and hiding
//    a row takes it (and its file) off the site at once.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import request from 'supertest';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb } from './helpers/db.js';
import app from '../app.js';
import poolModule from '../db/pool.js';
import staffSession from './helpers/staff-session.js';
import { createRequire } from 'module';
import uploads from '../lib/site-uploads.js';

// The donor site loads lib/ with Node's own require (createRequire), and so
// does lib/versions.js; load them the same way so the test and the pages
// share ONE block cache.
const requireCjs = createRequire(import.meta.url);
const versions = requireCjs('../lib/versions.js');
const blocks = requireCjs('../lib/public-blocks.js');
const site = requireCjs('../lib/public-site.js');

const { pool, query } = poolModule;
const { createStaffSession } = staffSession;
const SECRET = process.env.SESSION_SECRET;
const HOST = 'site.test';
const ORIGIN = `http://${HOST}`;
const STAMP = Date.now();
const TAG = `CMS test ${STAMP}`;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PAGES = path.join(ROOT, 'donor-site', 'pages');

const pdf = (extra = '') => Buffer.from(`%PDF-1.4\n1 0 obj << /Type /Catalog ${extra}>> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n`, 'latin1');
const noisyPng = (w, h) => {
  const raw = Buffer.alloc(w * h * 3);
  for (let i = 0; i < raw.length; i += 1) raw[i] = (i * 7919 + (i >> 3) * 104729) % 256;
  return sharp(raw, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
};

describe('uploads and validation (no database)', () => {
  it('reads a multipart form: fields, one file, and an empty file input is dropped', () => {
    const b = 'XyZ';
    const body = Buffer.from([
      `--${b}`, 'Content-Disposition: form-data; name="title"', '', 'Annual report',
      `--${b}`, 'Content-Disposition: form-data; name="pdf"; filename="a.pdf"', 'Content-Type: application/pdf', '', '%PDF-1.4 hi',
      `--${b}`, 'Content-Disposition: form-data; name="photo"; filename=""', 'Content-Type: application/octet-stream', '', '',
      `--${b}--`, ''].join('\r\n'));
    const { fields, files } = uploads.readForm(body, `multipart/form-data; boundary=${b}`);
    expect(fields).toEqual({ title: 'Annual report' });
    expect(Object.keys(files)).toEqual(['pdf']);
    expect(files.pdf.data.toString()).toBe('%PDF-1.4 hi');
    expect(() => uploads.readForm(Buffer.from('junk'), 'multipart/form-data; boundary=XyZ')).toThrow(/one piece/);
  });

  it('PDFs: magic bytes, 10 MB cap, cut-off files and active content refused', () => {
    expect(uploads.checkPdf(pdf()).bytes).toBeGreaterThan(0);
    expect(() => uploads.checkPdf(Buffer.from('\x89PNG\r\n\x1a\n0000000000'))).toThrow(/isn’t a PDF/);
    expect(() => uploads.checkPdf(Buffer.from('MZ fake.pdf renamed exe 0000'))).toThrow(/isn’t a PDF/);
    const big = Buffer.concat([pdf(), Buffer.alloc(uploads.MAX_PDF_BYTES)]);
    expect(() => uploads.checkPdf(big)).toThrow(/most is 10 MB/);
    expect(() => uploads.checkPdf(Buffer.from('%PDF-1.4\n1 0 obj << >> endobj\n'))).toThrow(/cut off/);
    expect(() => uploads.checkPdf(pdf('/OpenAction << /S /JavaScript /JS (app.alert(1)) >> '))).toThrow(/scripts/);
    expect(() => uploads.checkPdf(pdf('/AA << /O << /S /Launch /F (cmd.exe) >> >> '))).toThrow(/scripts/);
    expect(uploads.checkPdf(pdf('/Filter /JBIG2Decode ')).ext).toBe('pdf'); // not a false alarm
  });

  it('photos come out 600x600 JPEG under 200 KB with no metadata; logos 320x160; non-images refused', async () => {
    const big = await noisyPng(2400, 1800);
    expect(big.length).toBeGreaterThan(uploads.MAX_PHOTO_BYTES);
    const photo = await uploads.teamPhoto(big);
    expect(photo.data.length).toBeLessThanOrEqual(uploads.MAX_PHOTO_BYTES);
    const meta = await sharp(photo.data).metadata();
    expect([meta.format, meta.width, meta.height, meta.exif]).toEqual(['jpeg', 600, 600, undefined]);
    const logo = await uploads.partnerLogo(await noisyPng(900, 300));
    const lm = await sharp(logo.data).metadata();
    expect([lm.format, lm.width, lm.height]).toEqual(['webp', 320, 160]);
    await expect(uploads.teamPhoto(pdf())).rejects.toThrow(/JPEG, PNG or WebP/);
    await expect(uploads.teamPhoto(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(40)]))).rejects.toThrow(/couldn’t be read/);
  });

  it('field rules: plain text, emails, https web addresses, years, named contacts need a topic', () => {
    expect(site.validate('team', { full_name: 'A <b>' }).errors.full_name).toMatch(/plain text/);
    expect(site.validate('team', { full_name: 'A', public_email: 'nope' }).errors.public_email).toMatch(/valid email/);
    expect(site.validate('team', { full_name: 'A', is_named_contact: 'on' }).errors.contact_for_type).toMatch(/Choose what/);
    expect(site.validate('team', { full_name: 'A', sort_order: '1000' }).errors.sort_order).toMatch(/0 to 999/);
    expect(site.validate('team', { full_name: '  ' }).errors.full_name).toMatch(/Enter a name/);
    // Forms send '' for every empty field: all optional ones must accept it.
    expect(site.validate('team', { full_name: 'A', title: '', bio: '', contact_for_type: '', public_email: '', sort_order: '' }).errors).toBeUndefined();
    expect(site.validate('partners', { name: 'P', org_type: '', website: '' }).values).toMatchObject({ org_type: null, website: null });
    expect(site.validate('documents', { title: 'D', doc_type: 'policy', fiscal_year: '' }).values.fiscal_year).toBeNull();
    expect(site.validate('documents', { title: 'D', doc_type: '' }).errors.doc_type).toMatch(/type/);
    const ok = site.validate('team', { full_name: ' Ana ', is_visible: 'on', sort_order: '' }).values;
    expect(ok).toMatchObject({ full_name: 'Ana', is_visible: true, is_board: false, sort_order: 0, bio: null });
    expect(site.validate('partners', { name: 'X', website: 'example.org' }).values.website).toBe('https://example.org');
    expect(site.validate('partners', { name: 'X', website: 'javascript:alert(1)' }).errors.website).toMatch(/https/);
    expect(site.validate('partners', { name: 'X', website: 'http://example.org' }).errors.website).toMatch(/https/);
    expect(site.validate('documents', { title: 'R', doc_type: 'memo' }).errors.doc_type).toMatch(/type/);
    expect(site.validate('documents', { title: 'R', doc_type: 'policy', fiscal_year: '25' }).errors.fiscal_year).toMatch(/2000/);
  });

  it('public lists are escaped and use only classes Ash already has', () => {
    const html = site.renderTeam([{ full_name: '<img src=x>', title: 'A & B', bio: null, is_board: true, photo_s3_key: 'site/team/1-aaaaaaaaaaaa.jpg' }])
      + site.renderPartners([{ name: 'P "Q"', website: 'https://p.example', logo_s3_key: null }])
      + site.renderDocuments([{ document_id: 3, title: 'R<>', doc_type: 'policy', fiscal_year: 2025, file_bytes: 2400000 }])
      + site.renderNamedContacts([{ full_name: 'N', contact_for_type: 'donor', public_email: 'n@example.org' }]);
    expect(html).toContain('&lt;img src=x&gt;');
    expect(html).toContain('A &amp; B');
    expect(html).toContain('P &quot;Q&quot;');
    expect(html).toContain('(Policy, 2025, PDF, 2.3 MB)');
    const classes = new Set([...html.matchAll(/class="([^"]+)"/g)].flatMap((m) => m[1].split(' ')));
    expect([...classes].sort()).toEqual(['content-section', 'founders-layout', 'srca-heading--hunter', 'srca-heading--sage-large', 'story-photo']);
    // The stylesheets the donor layout links (tokens, components, styles).
    const pub = path.join(ROOT, 'donor-site', 'public');
    const css = ['css/tokens.css', 'css/components.css', 'styles.css'].map((f) => fs.readFileSync(path.join(pub, f), 'utf8')).join('\n');
    for (const c of classes) expect(css, c).toContain(`.${c}`);
  });
});

describeDb('public site content and lists', () => {
  const s = {};
  const ids = {};
  const agent = (who) => s[who];
  const get = (p, who) => {
    const r = request(app).get(p).set('Host', HOST);
    return who ? r.set('Cookie', agent(who).cookie) : r;
  };
  const postForm = (p, form = {}, who = 'editor', { csrf = true, origin = ORIGIN } = {}) => request(app).post(p)
    .set('Host', HOST).set('Origin', origin).set('Cookie', agent(who).cookie).type('form')
    .send(csrf ? { _csrf: agent(who).csrf, ...form } : form);
  const postMultipart = (p, fields = {}, files = {}, who = 'editor', { csrf = true, origin = ORIGIN } = {}) => {
    let r = request(app).post(p).set('Host', HOST).set('Origin', origin).set('Cookie', agent(who).cookie);
    for (const [k, v] of Object.entries(csrf ? { _csrf: agent(who).csrf, ...fields } : fields)) r = r.field(k, v);
    for (const [k, [buf, name]] of Object.entries(files)) r = r.attach(k, buf, name);
    return r;
  };
  const audits = async (action, recordId) => (await query(
    `SELECT details FROM audit_log WHERE action = $1 AND record_id = $2 ORDER BY audit_id`, [action, String(recordId)])).rows;
  // A field session on a staff page is signed out and sent to the login page.
  const signedOut = (res) => {
    expect(res.status).toBe(302);
    expect(res.headers.location).toMatch(/^\/admin\/login/);
  };
  const idFrom = (res) => Number(/\/(\d+)$/.exec(res.headers.location)?.[1]);

  beforeAll(async () => {
    for (const role of ['admin', 'viewer', 'field']) {
      ids[role] = (await query(`INSERT INTO app_user (email, full_name, role) VALUES ($1, $2, $3) RETURNING user_id`,
        [`cms-${role}-${STAMP}@example.org`, `CMS ${role}`, role])).rows[0].user_id;
    }
    ids.editor = (await query(`SELECT user_id FROM app_user WHERE email = 'editor@example.org'`)).rows[0].user_id;
    for (const role of ['admin', 'editor', 'viewer', 'field']) {
      const made = await createStaffSession(pool, { id: ids[role], role }, SECRET);
      s[role] = { cookie: made.cookie, csrf: made.csrf };
    }
  });

  afterAll(async () => {
    await query(`DELETE FROM fund_allocation WHERE category = 'cms_test'`);
    await query(`DELETE FROM team_member WHERE full_name LIKE $1`, [`${TAG}%`]);
    await query(`DELETE FROM governance_document WHERE title LIKE $1`, [`${TAG}%`]);
    await query(`UPDATE organization SET is_public_partner = false WHERE name LIKE $1`, [`${TAG}%`]);
    blocks.clearBlockCache();
  });

  it('migration 010 made a block for every region on the pages, and can run again', async () => {
    const html = [];
    const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).forEach((d) => (d.isDirectory()
      ? walk(path.join(dir, d.name)) : d.name.endsWith('.html') && html.push(fs.readFileSync(path.join(dir, d.name), 'utf8'))));
    walk(PAGES);
    const regions = new Set(html.flatMap((h) => [...h.matchAll(blocks.REGION)].map((m) => `${m[1]}.${m[2]}`)));
    expect(regions.size).toBe(12);
    const { rows } = await query(`SELECT page_key || '.' || block_key AS k, max_length FROM content_block`);
    const have = new Map(rows.map((r) => [r.k, r.max_length]));
    for (const k of regions) expect(have.has(k), k).toBe(true);
    // Each region's built-in text fits its block's limit.
    for (const h of html) for (const m of h.matchAll(blocks.REGION)) {
      expect(m[3].replace(/&amp;/g, '&').length, `${m[1]}.${m[2]}`).toBeLessThanOrEqual(have.get(`${m[1]}.${m[2]}`));
    }
    const sql = fs.readFileSync(path.join(ROOT, 'db', 'migrations', '010_public_site_cms.sql'), 'utf8');
    await query(sql);
    await query(sql);
    expect((await query(`SELECT count(*)::int AS n FROM content_block WHERE page_key = 'about' AND block_key = 'who_we_serve'`)).rows[0].n).toBe(1);
  });

  it('every public page renders its built-in HTML, minus the markers, when nothing is published or shown', async () => {
    blocks.clearBlockCache();
    for (const f of ['home.html', 'about.html', 'contact.html', 'accountability.html', 'give.html', 'our-work/education.html']) {
      const raw = fs.readFileSync(path.join(PAGES, f), 'utf8');
      const expected = raw.replace(blocks.REGION, (_m, _p, _b, t) => t).replace(site.LIST_REGION, (_m, _n, t) => t);
      expect(await site.renderPage(raw), f).toBe(expected);
      expect(expected).not.toMatch(/data-block|<!-- list:/);
    }
  });

  it('page text: published text shows escaped, the cache holds for 60 s, and publishing clears it', async () => {
    blocks.clearBlockCache();
    const { rows: [blk] } = await query(`SELECT block_id FROM content_block WHERE page_key = 'give' AND block_key = 'intro'`);
    const before = (await get('/give')).text;
    expect(before).toContain('Your support helps families in the Solomon Islands');
    expect(before).not.toContain('data-block');

    // Through the real flow (editor saves, editor publishes).
    const saved = await versions.saveDraft({ kind: 'content', id: blk.block_id, text: `Gifts & thanks ${STAMP}`, userId: ids.editor });
    expect(saved.ok).toBe(true);
    expect((await get('/give')).text).not.toContain(`Gifts &amp; thanks ${STAMP}`); // a draft never shows
    await versions.publish({ kind: 'content', id: blk.block_id, userId: ids.editor });
    const after = (await get('/give')).text;
    expect(after).toContain(`<p>Gifts &amp; thanks ${STAMP}</p>`); // cache cleared by publish
    expect(after).not.toContain('Your support helps families in the Solomon Islands with');

    // A body that bypassed cleanText is still escaped on the page.
    const { rows: [v] } = await query(`SELECT version_id FROM content_version WHERE block_id = $1 AND status = 'published'`, [blk.block_id]);
    await query(`UPDATE content_version SET body = $2 WHERE version_id = $1`, [v.version_id, `<script>x()</script>"${STAMP}`]);
    expect((await get('/give')).text).toContain(`Gifts &amp; thanks ${STAMP}`); // still cached (no publish)
    blocks.clearBlockCache();
    const escaped = (await get('/give')).text;
    expect(escaped).toContain(`&lt;script&gt;x()&lt;/script&gt;&quot;${STAMP}`);
    expect(escaped).not.toContain('<script>x()');

    // The cache expires by itself after TTL_MS.
    await query(`UPDATE content_version SET body = $2 WHERE version_id = $1`, [v.version_id, `Later ${STAMP}`]);
    expect((await blocks.loadPublished()).get('give.intro')).not.toBe(`Later ${STAMP}`);
    expect((await blocks.loadPublished(Date.now() + blocks.TTL_MS + 1)).get('give.intro')).toBe(`Later ${STAMP}`);

    // Back to the built-in text once nothing is published.
    await query(`DELETE FROM content_version WHERE block_id = $1`, [blk.block_id]);
    blocks.clearBlockCache();
    expect((await get('/give')).text).toContain('Your support helps families in the Solomon Islands');
  });

  it('who may do what: viewer reads only, field gets nothing, editor and admin change', async () => {
    for (const kind of ['team', 'partners', 'documents']) {
      expect((await get(`/admin/site/${kind}`, 'viewer')).status).toBe(200);
      signedOut(await get(`/admin/site/${kind}`, 'field'));
      expect((await get(`/admin/site/${kind}/new`, 'viewer')).status).toBe(403);
      expect((await get(`/admin/site/${kind}`, 'editor')).text).toContain(`href="/admin/site/${kind}/new"`);
      expect((await get(`/admin/site/${kind}`, 'viewer')).text).not.toContain(`href="/admin/site/${kind}/new"`);
    }
    expect((await get('/admin/site/nope', 'admin')).status).toBe(404);
    expect((await postMultipart('/admin/site/team/new', { full_name: `${TAG} viewer` }, {}, 'viewer')).status).toBe(403);
    signedOut(await postMultipart('/admin/site/team/new', { full_name: `${TAG} field` }, {}, 'field'));
    expect((await postMultipart('/admin/site/team/new', { full_name: `${TAG} nocsrf` }, {}, 'editor', { csrf: false })).status).toBe(403);
    expect((await postMultipart('/admin/site/team/new', { full_name: `${TAG} xsite` }, {}, 'editor', { origin: 'https://evil.example' })).status).toBe(403);
    expect((await query(`SELECT count(*)::int AS n FROM team_member WHERE full_name LIKE $1`, [`${TAG}%`])).rows[0].n).toBe(0);
    // The Site content page links here for viewers; field agents are signed
    // out of every staff page, Site content included.
    expect((await get('/admin/content', 'viewer')).text).toContain('href="/admin/site/team"');
    signedOut(await get('/admin/content', 'field'));
  });

  it('team: create (hidden), edit with a photo, show on About and Contact, hide, delete', async () => {
    const created = await postMultipart('/admin/site/team/new',
      { full_name: `${TAG} Ana`, title: 'Board chair', bio: 'Leads the board.', is_board: 'on', sort_order: '1' }, {}, 'editor');
    expect(created.status).toBe(303);
    const id = idFrom(created);
    expect((await query(`SELECT is_visible FROM team_member WHERE team_member_id = $1`, [id])).rows[0].is_visible).toBe(false);
    expect((await audits('team_create', id))[0].details.values.full_name).toBe(`${TAG} Ana`);
    expect((await get('/about')).text).not.toContain(`${TAG} Ana`);

    // Bad input: nothing saved, errors on the form.
    const bad = await postMultipart(`/admin/site/team/${id}`, { full_name: `${TAG} Ana`, public_email: 'nope', is_named_contact: 'on' }, { photo: [pdf(), 'me.jpg'] }, 'editor');
    expect(bad.status).toBe(400);
    expect(bad.text).toMatch(/valid email/);
    expect(bad.text).toMatch(/JPEG, PNG or WebP/);
    expect(bad.text).toContain('aria-invalid="true"');

    const photo = await noisyPng(1600, 1200);
    const edited = await postMultipart(`/admin/site/team/${id}`, {
      full_name: `${TAG} Ana`, title: 'Board chair', bio: 'Leads the board.', is_board: 'on', sort_order: '1',
      is_named_contact: 'on', contact_for_type: 'donor', public_email: 'ana@example.org', is_visible: 'on',
    }, { photo: [photo, 'ana.png'] }, 'admin');
    expect(edited.status).toBe(303);
    const row = (await query(`SELECT * FROM team_member WHERE team_member_id = $1`, [id])).rows[0];
    expect(row.photo_s3_key).toMatch(new RegExp(`^site/team/${id}-[0-9a-f]{12}\\.jpg$`));
    const [edit] = await audits('team_edit', id);
    expect(edit.details.visibility).toBe('show');
    expect(edit.details.changes.is_visible).toEqual([false, true]);
    expect(edit.details.changes.public_email).toEqual([null, 'ana@example.org']);

    const about = (await get('/about')).text;
    expect(about).toContain('<h2 class="srca-heading--hunter" id="board-title">Board</h2>');
    expect(about).toContain(`<h3 class="srca-heading--sage-large">${TAG} Ana</h3>`);
    const src = /src="(\/site-media\/team\/[^"]+)"/.exec(about)[1];
    const img = await get(src);
    expect(img.status).toBe(200);
    expect(img.headers['content-type']).toBe('image/jpeg');
    expect(img.body.length).toBeLessThanOrEqual(200 * 1024);
    const contact = (await get('/contact')).text;
    expect(contact).toContain(`Giving and donations: ${TAG} Ana, Board chair: <a href="mailto:ana@example.org">`);

    // Saving with no change writes nothing.
    const again = await postMultipart(`/admin/site/team/${id}`, {
      full_name: `${TAG} Ana`, title: 'Board chair', bio: 'Leads the board.', is_board: 'on', sort_order: '1',
      is_named_contact: 'on', contact_for_type: 'donor', public_email: 'ana@example.org', is_visible: 'on',
    }, {}, 'editor');
    expect(again.status).toBe(303);
    expect(await audits('team_edit', id)).toHaveLength(1);

    // Can't delete while shown.
    const refused = await postForm(`/admin/site/team/${id}/delete`, {}, 'editor');
    expect(refused.headers.location).toBe(`/admin/site/team/${id}`);
    expect((await query(`SELECT 1 FROM team_member WHERE team_member_id = $1`, [id])).rowCount).toBe(1);

    // Hide: gone from About, Contact and the photo URL at once.
    await postMultipart(`/admin/site/team/${id}`, { full_name: `${TAG} Ana`, title: 'Board chair', is_board: 'on', sort_order: '1' }, {}, 'editor');
    expect((await audits('team_edit', id)).at(-1).details.visibility).toBe('hide');
    expect((await get('/about')).text).not.toContain(`${TAG} Ana`);
    expect((await get('/contact')).text).not.toContain(`${TAG} Ana`);
    expect((await get(src)).status).toBe(404);
    expect((await get(`/admin/site/team/${id}/file`, 'viewer')).status).toBe(200); // staff still see it

    // Delete (hidden, nothing references it): row and file gone, audited.
    expect((await postForm(`/admin/site/team/${id}/delete`, {}, 'viewer')).status).toBe(403);
    const del = await postForm(`/admin/site/team/${id}/delete`, {}, 'editor');
    expect(del.headers.location).toBe('/admin/site/team');
    expect((await query(`SELECT 1 FROM team_member WHERE team_member_id = $1`, [id])).rowCount).toBe(0);
    expect((await audits('team_delete', id))[0].details.deleted.full_name).toBe(`${TAG} Ana`);
    expect(fs.existsSync(path.join(process.env.UPLOAD_DIR, row.photo_s3_key))).toBe(false);
  });

  it('partners: an organization shown as a partner appears on About; partners are never deleted', async () => {
    const res = await postMultipart('/admin/site/partners/new',
      { name: `${TAG} Orchard`, org_type: 'foundation', website: 'orchard.example.org', is_public_partner: 'on' },
      { logo: [await noisyPng(600, 600), 'logo.png'] }, 'editor');
    expect(res.status).toBe(303);
    const id = idFrom(res);
    expect((await audits('partner_create', id))[0].details.values.website).toBe('https://orchard.example.org');
    const about = (await get('/about')).text;
    expect(about).toContain('<h2 class="srca-heading--hunter" id="partners-title">Partners</h2>');
    expect(about).toMatch(new RegExp(`<a href="https://orchard.example.org" rel="noreferrer"><img src="/site-media/partners/${id}-[0-9a-f]{12}\\.webp" width="160" height="80" loading="lazy" alt=""> ${TAG} Orchard</a>`));
    const del = await postForm(`/admin/site/partners/${id}/delete`, {}, 'admin');
    expect(del.status).toBe(303);
    expect((await query(`SELECT 1 FROM organization WHERE org_id = $1`, [id])).rowCount).toBe(1);
    expect((await get(`/admin/site/partners/${id}`, 'editor')).text).not.toContain('Delete this partner');
  });

  it('documents: PDF only, 10 MB, shown on Accountability, served safely, hidden ones 404, cited ones kept', async () => {
    const wrong = await postMultipart('/admin/site/documents/new', { title: `${TAG} Report`, doc_type: 'annual_report' },
      { pdf: [await noisyPng(50, 50), 'report.pdf'] }, 'editor');
    expect(wrong.status).toBe(400);
    expect(wrong.text).toMatch(/isn’t a PDF/);
    const missing = await postMultipart('/admin/site/documents/new', { title: `${TAG} Report`, doc_type: 'annual_report' }, {}, 'editor');
    expect(missing.status).toBe(400);
    expect(missing.text).toMatch(/Choose a PDF file/);
    const tooBig = await postMultipart('/admin/site/documents/new', { title: `${TAG} Big`, doc_type: 'policy' },
      { pdf: [Buffer.concat([pdf(), Buffer.alloc(uploads.MAX_PDF_BYTES)]), 'big.pdf'] }, 'editor');
    expect(tooBig.status).toBe(400);
    expect(tooBig.text).toMatch(/most is 10 MB/);
    const huge = await postMultipart('/admin/site/documents/new', { title: `${TAG} Huge`, doc_type: 'policy' },
      { pdf: [Buffer.concat([pdf(), Buffer.alloc(uploads.MAX_FORM_BYTES)]), 'huge.pdf'] }, 'editor').catch((e) => e.response || { status: 'reset' });
    expect([413, 'reset']).toContain(huge.status);
    expect((await query(`SELECT count(*)::int AS n FROM governance_document WHERE title LIKE $1`, [`${TAG}%`])).rows[0].n).toBe(0);

    const ok = await postMultipart('/admin/site/documents/new',
      { title: `${TAG} Report`, doc_type: 'annual_report', fiscal_year: '2025', is_public: 'on' }, { pdf: [pdf(), 'r.pdf'] }, 'admin');
    expect(ok.status).toBe(303);
    const id = idFrom(ok);
    const doc = (await query(`SELECT * FROM governance_document WHERE document_id = $1`, [id])).rows[0];
    expect(doc.s3_key).toMatch(new RegExp(`^docs/${id}-cms-test-\\d+-report-[0-9a-f]{12}\\.pdf$`));
    expect(doc.uploaded_by).toBe(ids.admin);
    expect(doc.published_at).not.toBeNull();
    expect((await audits('document_create', id))[0].details.file.key).toBe(doc.s3_key);

    const acc = (await get('/accountability')).text;
    expect(acc).toContain(`<li><a href="/documents/${id}">${TAG} Report</a> (Annual report, 2025, PDF, 1 KB)</li>`);
    expect(acc).not.toContain('will be added here when available');
    const file = await get(`/documents/${id}`);
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toBe('application/pdf');
    expect(file.headers['content-security-policy']).toMatch(/sandbox/);
    expect(file.headers['x-content-type-options']).toBe('nosniff');

    // Cited by the funding chart: hide is fine, delete is refused.
    await query(`INSERT INTO fund_allocation (fiscal_year, category, pillar_id, amount_usd, source_document_id) VALUES (2099, 'cms_test', NULL, 1, $1)`, [id]);
    await postMultipart(`/admin/site/documents/${id}`, { title: `${TAG} Report`, doc_type: 'annual_report', fiscal_year: '2025' }, {}, 'editor');
    expect((await get(`/documents/${id}`)).status).toBe(404);
    expect((await get('/accountability')).text).toContain('will be added here when available');
    await postForm(`/admin/site/documents/${id}/delete`, {}, 'editor');
    expect((await query(`SELECT 1 FROM governance_document WHERE document_id = $1`, [id])).rowCount).toBe(1);
    expect((await audits('document_delete', id))).toHaveLength(0);
    // Uncited and hidden: delete works.
    await query(`DELETE FROM fund_allocation WHERE category = 'cms_test'`);
    await postForm(`/admin/site/documents/${id}/delete`, {}, 'admin');
    expect((await query(`SELECT 1 FROM governance_document WHERE document_id = $1`, [id])).rowCount).toBe(0);
    expect((await audits('document_delete', id))).toHaveLength(1);
  });
});
