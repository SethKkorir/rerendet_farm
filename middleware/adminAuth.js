// middleware/adminAuth.js — Unified permission-based admin guard backed by config/permissionsConfig.js
import asyncHandler from 'express-async-handler';
import {
  ROLES,
  ROLE_PERMISSIONS,
  can,
  isAdminRole,
  isSuperAdminRole
} from '../config/permissionsConfig.js';
import { logActivity } from '../utils/activityLogger.js';

const FINANCE_READ_PERMS = new Set([
  'payments.view',
  'payments.read',
  'statements.view',
  'reports.view',
  'reports.read',
  'analytics:view'
]);

/**
 * adminAuth(requiredPermissions: string[])
 * - expects req.user to be set by protect middleware
 * - blocks customers from all admin routes
 * - checks permissions via can(user, perm) from config/permissionsConfig.js
 */
export const adminAuth = (requiredPermissions = []) => {
  return asyncHandler(async (req, res, next) => {
    const user = req.user;

    if (!user) {
      res.status(401);
      throw new Error('Not authenticated');
    }

    if (!isAdminRole(user)) {
      res.status(403);
      throw new Error('Not authorized as admin');
    }

    if (user.isActive === false) {
      res.status(403);
      throw new Error('Admin account is deactivated');
    }

    if (user.isVerified === false) {
      res.status(403);
      throw new Error('Admin account requires verification');
    }

    const perms = Array.isArray(requiredPermissions)
      ? requiredPermissions
      : (requiredPermissions ? [requiredPermissions] : []);

    if (perms.length > 0) {
      const missing = perms.filter((perm) => !can(user, perm));
      if (missing.length > 0) {
        res.status(403);
        throw new Error(`Insufficient permissions. Required: ${missing.join(', ')}`);
      }

      // Log read-only finance access by super_admin for audit transparency
      if (isSuperAdminRole(user) && perms.some((p) => FINANCE_READ_PERMS.has(p))) {
        logActivity(
          req,
          'SUPER_ADMIN_FINANCE_READ',
          `${req.method} ${req.originalUrl}`,
          user._id,
          {
            actionCategory: 'finance_read_audit',
            permissions: perms,
            actorRole: 'super_admin'
          }
        ).catch(() => { });
      }
    }

    next();
  });
};

export { ROLES, ROLE_PERMISSIONS as PERMISSIONS };
export default adminAuth;
