// config/permissionsConfig.js
// Single source of truth for Roles & Permissions.
// Adding a new role in the future requires ONLY editing ROLE_PERMISSIONS here — no route edits.

export const ROLES = {
  CUSTOMER: 'customer',
  ADMIN: 'admin',
  SUPER_ADMIN: 'super_admin'
};

/**
 * Normalize legacy role variants ('super-admin', 'owner', etc.) into canonical role keys.
 */
export const normalizeRole = (userOrRole) => {
  if (!userOrRole) return ROLES.CUSTOMER;
  const raw = typeof userOrRole === 'string'
    ? userOrRole
    : (userOrRole.role || (userOrRole.userType === 'admin' ? ROLES.ADMIN : ROLES.CUSTOMER));

  const cleaned = String(raw || '').trim().toLowerCase();
  if (cleaned === 'super-admin' || cleaned === 'super_admin') return ROLES.SUPER_ADMIN;
  if (cleaned === 'admin' || cleaned === 'owner') return ROLES.ADMIN;
  return ROLES.CUSTOMER;
};

export const isAdminRole = (userOrRole) => {
  const r = normalizeRole(userOrRole);
  return r === ROLES.ADMIN || r === ROLES.SUPER_ADMIN;
};

export const isSuperAdminRole = (userOrRole) => normalizeRole(userOrRole) === ROLES.SUPER_ADMIN;

/**
 * Canonical permission sets per role.
 * - `admin` (business owners): runs all shop & finance operations (including refunds, orders, products, customers, reports).
 * - `super_admin` (platform developer): owns platform layer (maintenance, system settings, gateway keys, admin lifecycle,
 *   last-resort 2FA reset, full audit log) plus read-only visibility into finance/orders for debugging.
 *   `super_admin` does NOT hold `refunds.issue` — finance mutations belong to `admin`.
 */
export const ROLE_PERMISSIONS = {
  [ROLES.CUSTOMER]: [],

  [ROLES.ADMIN]: [
    // Orders & Fulfilment
    'orders.view', 'orders.update', 'orders.fulfil',
    'orders.read', 'orders.write', 'orders:view', 'orders:manage', 'orders:update_status',

    // Products, Inventory, Coupons
    'products.manage', 'inventory.manage', 'coupons.manage',
    'products:manage', 'inventory.read', 'inventory.write',

    // Customers
    'customers.view', 'customers.manage',
    'users.read', 'users.manage', 'users:view', 'users:edit', 'users:manage',

    // Finance & Reporting (owned by business admins)
    'payments.view', 'payments.read', 'payments.verify', 'payments:verify', 'payments.override',
    'refunds.issue',
    'statements.view', 'reports.view', 'reports.read', 'analytics:view', 'dashboard:view',

    // Admin Security (peer 2FA reset & account lock)
    'security.reset_2fa', 'security.lock_account',

    // Storefront Business Operations
    'contacts:manage', 'marketing:manage', 'settings:manage',

    // Filtered business audit visibility
    'audit.view_business', 'logs:view'
  ],

  [ROLES.SUPER_ADMIN]: [
    // Platform & Admin Lifecycle (super_admin ONLY)
    'admins.create', 'admins.remove', 'admins.manage', 'super-admin',
    'system.maintenance', 'system.settings', 'system.gateway_keys',
    'settings.manage', 'settings:manage', 'settings.security',

    // Security & Full Audit Log
    'security.reset_2fa', 'security.lock_account',
    'audit.view', 'audit.view_business', 'logs:view',

    // Read-only visibility for platform debugging (finance mutations excluded)
    'dashboard:view',
    'orders.view', 'orders.read', 'orders:view',
    'customers.view', 'users.read', 'users:view',
    'inventory.read',
    'payments.view', 'payments.read',
    'statements.view', 'reports.view', 'reports.read', 'analytics:view'
  ]
};

// Map legacy colon/dot permission aliases to canonical keys so existing routes keep working seamlessly
const PERMISSION_ALIASES = {
  'orders:view': 'orders.view',
  'orders.read': 'orders.view',
  'orders:update_status': 'orders.update',
  'orders.write': 'orders.update',
  'orders:manage': 'orders.update',
  'products:manage': 'products.manage',
  'inventory.write': 'inventory.manage',
  'users:view': 'customers.view',
  'users.read': 'customers.view',
  'users:edit': 'customers.manage',
  'users:manage': 'customers.manage',
  'users.manage': 'customers.manage',
  'payments.read': 'payments.view',
  'reports.read': 'reports.view',
  'analytics:view': 'reports.view',
  'logs:view': 'audit.view_business'
};

/**
 * Core permission check: can(user, 'refunds.issue')
 * Works with canonical keys AND legacy aliases.
 */
export const can = (user, permission) => {
  if (!user || !permission) return false;
  if (user.isActive === false) return false;

  const role = normalizeRole(user);
  const rolePerms = ROLE_PERMISSIONS[role] || [];
  const customPerms = Array.isArray(user.adminPermissions) ? user.adminPermissions : [];

  if (rolePerms.includes(permission) || customPerms.includes(permission)) {
    return true;
  }

  const canonical = PERMISSION_ALIASES[permission];
  if (canonical && (rolePerms.includes(canonical) || customPerms.includes(canonical))) {
    return true;
  }

  return false;
};

export const getPermissionsForUser = (user) => {
  if (!user) return [];
  const role = normalizeRole(user);
  const set = new Set(ROLE_PERMISSIONS[role] || []);
  if (Array.isArray(user.adminPermissions)) {
    user.adminPermissions.forEach((p) => set.add(p));
  }
  return Array.from(set);
};
