// middleware/permissions.js — Unified Permission Enforcement Middleware
import { SESSION_IDLE_TIMEOUT_MS } from '../config/tokenConfig.js';
import {
  ROLE_PERMISSIONS,
  can,
  isSuperAdminRole,
  normalizeRole
} from '../config/permissionsConfig.js';
import { logActivity } from '../utils/activityLogger.js';

export { ROLE_PERMISSIONS, can, normalizeRole };

const FINANCE_READ_SCOPES = new Set([
  'payments.view',
  'payments.read',
  'statements.view',
  'reports.view',
  'reports.read'
]);

/**
 * Middleware factory: requirePermission('refunds.issue') or requireCan('system.maintenance')
 * Enforces permission checks via config/permissionsConfig.js without role hardcoding in routes.
 */
export const requirePermission = (scope) => {
  return async (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        message: 'Authentication required.'
      });
    }

    if (req.user.isActive === false) {
      return res.status(403).json({
        success: false,
        message: 'Account is deactivated.'
      });
    }

    if (!can(req.user, scope)) {
      return res.status(403).json({
        success: false,
        message: `Access denied. Required permission: ${scope}`
      });
    }

    // Idle session enforcement for high-risk permissions
    if (
      scope === 'settings.security' ||
      scope === 'payments.override' ||
      scope === 'refunds.issue' ||
      scope === 'system.gateway_keys' ||
      scope === 'system.maintenance' ||
      scope === 'admins.create' ||
      scope === 'admins.remove'
    ) {
      if (req.user.jti) {
        try {
          const AdminSession = (await import('../models/AdminSession.js')).default;
          const sessionDoc = await AdminSession.findOne({ jti: req.user.jti });
          if (sessionDoc && sessionDoc.lastActivityAt) {
            const idleTime = Date.now() - new Date(sessionDoc.lastActivityAt).getTime();
            if (idleTime > SESSION_IDLE_TIMEOUT_MS) {
              return res.status(401).json({
                success: false,
                message: 'Session idle too long. Please re-authenticate to perform this action.'
              });
            }
          }
        } catch (err) {
          console.error('Error during idle timeout check:', err);
        }
      }
    }

    // Audit every read-only finance access by super_admin (for debugging transparency)
    if (isSuperAdminRole(req.user) && FINANCE_READ_SCOPES.has(scope)) {
      logActivity(
        req,
        'SUPER_ADMIN_FINANCE_READ',
        `${req.method} ${req.originalUrl}`,
        req.user._id,
        {
          actionCategory: 'finance_read_audit',
          scope,
          actorRole: 'super_admin'
        }
      ).catch(() => { });
    }

    next();
  };
};

export const requireCan = requirePermission;
