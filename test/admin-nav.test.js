// Grouped staff navigation (lib/admin-nav.js, views/admin/navigation.ejs).
//  1. For admin, editor and viewer the visible links are EXACTLY the set
//     each role is allowed, empty groups are not drawn, Settings is
//     admin-only, and the older page flags can still hide a link.
//  2. The template draws what buildNav returns (rendered with EJS, no app).
//  3. Hiding a link is not the security: a viewer still gets 403 on write
//     routes, typed by hand with a valid CSRF token and Origin.
import path from 'path';
import crypto from 'crypto';
import ejs from 'ejs';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeDb } from './helpers/db.js';
import adminNav from '../lib/admin-nav.js';
import staffSession from './helpers/staff-session.js';

const { buildNav, visibleHrefs } = adminNav;
const NAV_VIEW = path.join(__dirname, '..', 'views', 'admin', 'navigation.ejs');

// What each role may see, written out by hand (not derived from the code
// under test), from the routes' own checks.
const EXPECTED = {
  admin: ['/admin', '/admin/okrs', '/admin/review', '/admin/conflicts', '/admin/places', '/admin/field-devices', '/admin/playbook',
    '/admin/inquiries', '/admin/projects', '/admin/newsletters', '/admin/newsletters/subscribers', '/admin/content', '/admin/staff', '/admin/audit'],
  editor: ['/admin', '/admin/okrs', '/admin/review', '/admin/conflicts', '/admin/places', '/admin/field-devices', '/admin/playbook',
    '/admin/inquiries', '/admin/projects', '/admin/newsletters', '/admin/newsletters/subscribers', '/admin/content'],
  // Read pages only.
  viewer: ['/admin', '/admin/okrs', '/admin/review', '/admin/conflicts', '/admin/places',
    '/admin/inquiries', '/admin/projects', '/admin/newsletters', '/admin/newsletters/subscribers', '/admin/content'],
};
const groupsOf = (opts) => buildNav(opts).filter((i) => i.type === 'group').map((i) => i.label);

describe('buildNav: who sees what', () => {
  for (const role of Object.keys(EXPECTED)) {
    it(`${role}: visible links are exactly the permitted set`, () => {
      expect(visibleHrefs({ role }).sort()).toEqual([...EXPECTED[role]].sort());
    });
  }

  it('top level is Ash\'s structure plus Goals (admin)', () => {
    expect(buildNav({ role: 'admin' }).map((i) => i.label))
      .toEqual(['Overview', 'Goals', 'Field work', 'Communications', 'Open projects', 'Site content', 'Administration']);
    // Communications holds the inquiries, the newsletter and #73's
    // subscribers; every role that reads issues also reads subscribers.
    for (const role of ['admin', 'editor', 'viewer']) {
      const c = buildNav({ role }).find((i) => i.label === 'Communications');
      expect(c.type).toBe('group');
      expect(c.links.map((l) => [l.label, l.href])).toEqual([
        ['Contact inquiries', '/admin/inquiries'], ['Newsletter', '/admin/newsletters'],
        ['Newsletter subscribers', '/admin/newsletters/subscribers']]);
    }
    const onSubs = buildNav({ role: 'viewer', activePage: 'newsletter-subscribers' }).find((i) => i.label === 'Communications');
    expect(onSubs.current).toBe(true);
    expect(onSubs.links.find((l) => l.current).label).toBe('Newsletter subscribers');
  });

  it('Administration is admin-only, and a group with no visible links is not drawn', () => {
    expect(groupsOf({ role: 'admin' })).toContain('Administration');
    expect(groupsOf({ role: 'editor' })).not.toContain('Administration');
    expect(groupsOf({ role: 'viewer' })).not.toContain('Administration');
    // A page that turns off both Administration links loses the whole group.
    expect(groupsOf({ role: 'admin', flags: { canManageStaff: false, canReadAudit: false } })).not.toContain('Administration');
    // Field agents have content-only access (#74); they see no staff tools.
    expect(visibleHrefs({ role: 'field' })).toEqual(['/admin/content']);
    // An unknown or missing role sees nothing at all, not empty menus.
    expect(buildNav({ role: 'unknown' })).toEqual([]);
    expect(buildNav({})).toEqual([]);
  });

  it('older page flags can hide a link but never show one the role lacks', () => {
    expect(visibleHrefs({ role: 'editor', flags: { navPlaybook: false } })).not.toContain('/admin/playbook');
    expect(visibleHrefs({ role: 'viewer', flags: { navPlaybook: true, navFieldDevices: true, canManageStaff: true } }))
      .toEqual(visibleHrefs({ role: 'viewer' }));
    // showFieldLinks: false (the no-database local preview) hides the
    // field, supporter, newsletter and site links, as the flat nav did.
    expect(visibleHrefs({ role: 'admin', showFieldLinks: false }).sort())
      .toEqual(['/admin', '/admin/audit', '/admin/okrs', '/admin/staff']);
  });

  it('marks the current child link and its group', () => {
    const field = buildNav({ role: 'editor', activePage: 'conflicts' }).find((i) => i.label === 'Field work');
    expect(field.current).toBe(true);
    expect(field.links.filter((l) => l.current).map((l) => l.href)).toEqual(['/admin/conflicts']);
    expect(buildNav({ role: 'editor', activePage: 'conflicts' }).find((i) => i.label === 'Communications').current).toBe(false);
  });
});

describe('navigation.ejs draws buildNav', () => {
  const render = (role, extra = {}) => ejs.renderFile(NAV_VIEW, {
    adminNav, navRole: role, navClass: 'admin-staff-nav--desktop', navName: 'admin-desktop-navigation', activePage: 'inquiries', showFieldLinks: true, ...extra,
  });
  const hrefs = (html) => [...html.matchAll(/<a class="admin-nav-control" href="([^"]+)"/g)].map((m) => m[1]);

  for (const role of Object.keys(EXPECTED)) {
    it(`${role}: the rendered links equal the permitted set`, async () => {
      expect(hrefs(await render(role)).sort()).toEqual([...EXPECTED[role]].sort());
    });
  }

  it('Ash\'s markup: <details name> groups, aria-current on the child, admin-nav-current on its group', async () => {
    const html = await render('admin');
    expect(html).toContain('<nav class="admin-staff-nav admin-staff-nav--desktop" aria-label="Staff navigation">');
    expect(html.match(/<details class="admin-nav-group" name="admin-desktop-navigation">/g)).toHaveLength(3); // Field work, Communications, Administration
    expect(html).toMatch(/href="\/admin\/inquiries" aria-current="page"/);
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toContain('<summary class="admin-nav-control admin-nav-current">Communications</summary>');
    expect(html).toContain('<script src="/js/admin-nav.js" defer></script>');
  });

  it('the phone Menu copy of the nav does not load the script a second time', async () => {
    expect(await render('admin', { navClass: 'admin-staff-nav--mobile', navName: 'admin-mobile-navigation' })).not.toContain('admin-nav.js');
  });
});

describeDb('a hidden link is not the security: viewers still get 403', () => {
  let app;
  let pool;
  let viewer;
  const HOST = 'nav.test';
  const ORIGIN = `http://${HOST}`;
  const email = `nav-viewer-${crypto.randomUUID()}@example.org`;

  beforeAll(async () => {
    app = (await import('../app.js')).default;
    pool = (await import('../db/pool.js')).default.pool;
    const { rows: [u] } = await pool.query(
      `INSERT INTO app_user (email, full_name, role) VALUES ($1, 'Nav Viewer', 'viewer') RETURNING user_id`, [email]);
    viewer = await staffSession.createStaffSession(pool, { id: u.user_id, role: 'viewer' }, process.env.SESSION_SECRET);
  });
  afterAll(async () => {
    await pool.query(`DELETE FROM "session" WHERE sid = $1`, [viewer.sid]);
    await pool.query(`DELETE FROM app_user WHERE email = $1`, [email]);
  });

  const get = (p) => request(app).get(p).set('Host', HOST).set('Cookie', viewer.cookie);
  const post = (p) => request(app).post(p).set('Host', HOST).set('Origin', ORIGIN).set('Cookie', viewer.cookie)
    .type('form').send({ _csrf: viewer.csrf });

  it.each([
    `/admin/review/${crypto.randomUUID()}/approve`,
    '/admin/conflicts/1/resolve',
    '/admin/field-devices/00000000-0000-4000-8000-000000000000/sign-out',
    '/admin/playbook/1/approve-pis',
    '/admin/newsletters',
    '/admin/newsletters/1/publish',
    '/admin/inquiries/1/contact',
    '/admin/inquiries/export',
    '/admin/projects',
    '/admin/businesses/1/publish',
    '/admin/staff',
  ])('POST %s -> 403', async (p) => {
    expect((await post(p)).status).toBe(403);
  });

  it.each(['/admin/field-devices', '/admin/playbook', '/admin/staff', '/admin/audit'])('GET %s (not in the viewer nav) -> 403', async (p) => {
    expect((await get(p)).status).toBe(403);
  });

  it('the pages in the viewer nav do open, and the nav shows exactly them', async () => {
    const res = await get('/admin/okrs');
    expect(res.status).toBe(200);
    const nav = res.text.match(/<nav class="admin-staff-nav admin-staff-nav--desktop" aria-label="Staff navigation">([\s\S]*?)<\/nav>/)[1];
    const links = [...nav.matchAll(/<a class="admin-nav-control" href="([^"]+)"/g)].map((m) => m[1]);
    expect(links.sort()).toEqual([...EXPECTED.viewer].sort());
  });
});
