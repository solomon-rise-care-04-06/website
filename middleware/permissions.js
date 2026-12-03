const ROLE_PERMISSIONS = Object.freeze({
  admin: Object.freeze([
    'dashboard:view', 'field:read', 'field:review', 'conflicts:resolve',
    'staff:manage', 'playbook:read', 'playbook:edit',
    'content:read', 'content:edit', 'content:publish',
    'supporter-drafts:read', 'supporter-drafts:manage', 'digest:read',
    'audit:read', 'crm:read', 'crm:edit', 'crm:export',
  ]),
  editor: Object.freeze([
    'dashboard:view', 'field:read', 'field:review', 'conflicts:resolve',
    'playbook:read', 'playbook:edit', 'supporter-drafts:read',
    'content:read', 'content:edit', 'content:publish',
    'supporter-drafts:manage', 'digest:read', 'crm:read', 'crm:edit',
  ]),
  viewer: Object.freeze([
    'dashboard:view', 'field:read', 'playbook:read',
    'content:read', 'supporter-drafts:read', 'digest:read', 'crm:read',
  ]),
  field: Object.freeze([
    'content:read', 'content:edit',
  ]),
});

const ROLE_LABELS = Object.freeze({ admin: 'Admin', editor: 'Editor', viewer: 'Viewer', field: 'Field agent' });

function hasPermission(role, permission) {
  return Boolean(ROLE_PERMISSIONS[role]?.includes(permission));
}

function requirePermission(permission) {
  return (req, res, next) => {
    if (!req.session?.user || !hasPermission(req.session.user.role, permission)) {
      return res.status(403).send('You do not have permission to access this page.');
    }
    next();
  };
}

module.exports = { ROLE_LABELS, ROLE_PERMISSIONS, hasPermission, requirePermission };
