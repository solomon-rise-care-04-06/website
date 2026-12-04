// The staff navigation's structure and who sees what. Owner: Michael.
// views/admin/navigation.ejs (Ash's markup since #75) only draws what buildNav()
// returns; the rules live here so they can be unit tested without a browser.
//
// Why groups: the flat row had grown to 11 links and no longer fit a phone
// or scanned well on a laptop. Seven top-level items, three of them small
// menus, each a native <details name> (Ash's markup, #75) so it works with
// no JavaScript, with the keyboard, and only one opens at a time.
//
// Who sees what: each link names the permission its route checks
// (middleware/permissions.js, hasPermission). A link the role lacks is not
// drawn, and a group left with no links is not drawn either. This is
// convenience only: the routes check permissions themselves, so a hand-typed
// URL still gets 403 (test/admin-nav.test.js checks that too).
//
// Older locals: pages already pass navFieldDevices, navPlaybook,
// navNewsletter, navProjects, navContent, canManageStaff and canReadAudit
// (and showFieldLinks: false in the no-database local preview). They still
// work: when a page sets one, the link needs BOTH that flag and the
// permission. When a page doesn't set it, the permission alone decides. So
// no page can show a link it couldn't before; it can only hide one.

const { hasPermission } = require('../middleware/permissions');

// The tree. `page` is the activePage / navCurrent value each page already
// passes; `flag` is the older local that can also hide the link; `field`
// marks the links the local preview (showFieldLinks: false) hides, as before.
// Since #75 the structure and group names are Ash's (Field work,
// Communications, Administration; Open projects and Site content as plain
// links), with #67's Goals link and #73's Newsletter subscribers added.
// Inquiries is a top-level link (Dec 2026): staff check it daily for the
// "needs a reply" flag, so it shouldn't sit in a menu with the newsletter,
// which is used every couple of weeks.
const NAV_TREE = Object.freeze([
  { label: 'Overview', href: '/admin', page: 'overview', permission: 'dashboard:view' },
  { label: 'Goals', href: '/admin/okrs', page: 'okrs', permission: 'dashboard:view' },
  { label: 'Inquiries', href: '/admin/inquiries', page: 'inquiries', permission: 'crm:read', field: true },
  {
    label: 'Field work', key: 'field', children: [
      { label: 'Field review', href: '/admin/review', page: 'review', permission: 'field:read', field: true },
      { label: 'Sync conflicts', href: '/admin/conflicts', page: 'conflicts', permission: 'field:read', field: true },
      // routes/admin-places.js: viewers read (field:read), editors and admins edit.
      { label: 'Projects & businesses', href: '/admin/places', page: 'places', permission: 'field:read', field: true },
      // Field phones and Playbook: the routes use admin/editor and
      // playbook:edit (routes/admin-field.js); field:review is exactly
      // admin + editor.
      { label: 'Field phones', href: '/admin/field-devices', page: 'field-devices', permission: 'field:review', flag: 'navFieldDevices', field: true },
      { label: 'Playbook', href: '/admin/playbook', page: 'playbook', permission: 'playbook:edit', flag: 'navPlaybook', field: true },
    ],
  },
  {
    // Newsletter subscribers (#73): open to admin, editor and viewer
    // (routes/admin-newsletter.js canRead), which is exactly
    // supporter-drafts:read, the same as the issues.
    label: 'Communications', key: 'communications', children: [
      { label: 'Newsletter', href: '/admin/newsletters', page: 'newsletters', permission: 'supporter-drafts:read', flag: 'navNewsletter', field: true },
      { label: 'Newsletter subscribers', href: '/admin/newsletters/subscribers', page: 'newsletter-subscribers', permission: 'supporter-drafts:read', flag: 'navNewsletter', field: true },
    ],
  },
  { label: 'Open projects', href: '/admin/projects', page: 'projects', permission: 'projects:read', flag: 'navProjects', field: true },
  { label: 'Site content', href: '/admin/content', page: 'content', permission: 'content:read', flag: 'navContent', field: true },
  {
    // staff:manage and audit:read are admin-only, so Administration is admin-only.
    label: 'Administration', key: 'administration', children: [
      { label: 'Staff', href: '/admin/staff', page: 'staff', permission: 'staff:manage', flag: 'canManageStaff' },
      { label: 'Audit log', href: '/admin/audit', page: 'audit', permission: 'audit:read', flag: 'canReadAudit' },
    ],
  },
]);

function visible(link, { role, flags, showFieldLinks }) {
  if (link.field && showFieldLinks === false) return false;
  if (link.flag && flags[link.flag] !== undefined && !flags[link.flag]) return false;
  return hasPermission(role, link.permission);
}

// -> [{ type: 'link', label, href, current }
//     | { type: 'group', key, label, current, links: [{ label, href, current }] }]
// `flags` is the template's locals (or any object with the older flags).
function buildNav({ role, activePage, flags = {}, showFieldLinks } = {}) {
  const ctx = { role, flags, showFieldLinks };
  const out = [];
  for (const item of NAV_TREE) {
    if (item.children) {
      const links = item.children.filter((c) => visible(c, ctx))
        .map((c) => ({ label: c.label, href: c.href, current: c.page === activePage }));
      if (links.length) out.push({ type: 'group', key: item.key, label: item.label, current: links.some((l) => l.current), links });
    } else if (visible(item, ctx)) {
      out.push({ type: 'link', label: item.label, href: item.href, current: item.page === activePage });
    }
  }
  return out;
}

// Every href a role can see, flattened (tests and docs).
const visibleHrefs = (opts) => buildNav(opts).flatMap((i) => (i.type === 'group' ? i.links.map((l) => l.href) : [i.href]));

module.exports = { NAV_TREE, buildNav, visibleHrefs };
