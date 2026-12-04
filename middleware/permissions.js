// IS 403 (login + access control): the one list of what each staff role may do.
// Routes ask for a named permission ("crm:edit") instead of a role, so changing
// what a role can do is a one-line edit here, not a hunt through every route.
// The lists are frozen so no code can grant a permission at runtime.
// The 'field' role has no entry: field agents use the field app (token sign-in,
// lib/field-auth.js), not the staff site.
const ROLE_PERMISSIONS = Object.freeze({
  admin: Object.freeze([
    'dashboard:view', 'field:read', 'field:review', 'conflicts:resolve',
    'staff:manage', 'playbook:read', 'playbook:edit',
    'supporter-drafts:read', 'supporter-drafts:manage', 'digest:read',
    'audit:read', 'crm:read', 'crm:edit', 'crm:export',
    // University project board (routes/admin-projects.js).
    'projects:read', 'projects:edit',
    // Site content: drafts and publishing (routes/admin-content.js).
    'content:read', 'content:edit', 'content:publish',
  ]),
  editor: Object.freeze([
    'dashboard:view', 'field:read', 'field:review', 'conflicts:resolve',
    'playbook:read', 'playbook:edit', 'supporter-drafts:read',
    'supporter-drafts:manage', 'digest:read', 'crm:read', 'crm:edit',
    'projects:read', 'projects:edit',
    'content:read', 'content:edit', 'content:publish',
  ]),
  viewer: Object.freeze([
    'dashboard:view', 'field:read', 'playbook:read',
    'supporter-drafts:read', 'digest:read', 'crm:read',
    'projects:read', 'content:read',
  ]),
});

const ROLE_LABELS = Object.freeze({ admin: 'Admin', editor: 'Editor', viewer: 'Viewer', field: 'Field agent' });

// Deny by default: an unknown role or permission name returns false.
function hasPermission(role, permission) {
  return Boolean(ROLE_PERMISSIONS[role]?.includes(permission));
}

// Route guard, placed before the handler so a refused request never reaches
// the database. It reads the role from the session, which requireLogin
// refreshes from the database on each request, so a demoted user loses access
// at once. 403 (not a redirect to login): the user is signed in, just not
// allowed here.
function requirePermission(permission) {
  return (req, res, next) => {
    if (!req.session?.user || !hasPermission(req.session.user.role, permission)) {
      return res.status(403).send('You do not have permission to access this page.');
    }
    next();
  };
}

module.exports = { ROLE_LABELS, ROLE_PERMISSIONS, hasPermission, requirePermission };
