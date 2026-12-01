// middleware/authMiddleware.js - ZERO TRUST & ROLE-BASED ACCESS CONTROL
import asyncHandler from 'express-async-handler';
import dotenv from 'dotenv';
import {
  verifyAccessToken,
  generateFingerprintHash,
  getClientIp,
  ADMIN_ACCESS_COOKIE,
  CUSTOMER_ACCESS_COOKIE
} from '../utils/generateToken.js';
import { SESSION_IDLE_TIMEOUT_MS } from '../config/tokenConfig.js';
import { ensureGuestCartToken } from '../services/cartService.js';

dotenv.config();

const getRequestAccessToken = (req) => {
  const authHeader = req.headers.authorization;
  const authScope = (req.headers['x-auth-scope'] || '').toLowerCase();
  const path = (req.originalUrl || req.path || '').toLowerCase();
  const adminSegment = (process.env.ADMIN_PATH_SEGMENT || 'admin').toLowerCase();
  const isAdminPath = path.includes('/api/admin') || path.includes(`/${adminSegment}`);
  const isAdminContext = authScope === 'admin' || isAdminPath;
  let token = null;

  if (req.cookies) {
    if (isAdminContext) {
      // Admin context ONLY reads admin cookie (never customer cookie)
      token = req.cookies[ADMIN_ACCESS_COOKIE] || null;
    } else {
      // Storefront / customer context ONLY reads customer cookie (NEVER admin cookie)
      token = req.cookies[CUSTOMER_ACCESS_COOKIE] || null;
    }
  }

  if (!token && authHeader?.startsWith('Bearer ')) {
    token = authHeader.split(' ')[1];
  }

  return token;
};

const setAuthenticatedUser = async (req, token) => {
  const decoded = verifyAccessToken(token);

  if (decoded.fpt) {
    const ip = getClientIp(req);
    const userAgent = req.headers['user-agent'] || '';
    const currentFpt = generateFingerprintHash(ip, userAgent);
    if (decoded.fpt !== currentFpt) {
      throw Object.assign(new Error('Session fingerprint verification failed. Re-authentication required.'), {
        code: 'SESSION_FINGERPRINT_MISMATCH'
      });
    }
  }

  const decodedRole = (decoded.role || 'customer').toLowerCase();
  const isAdminUser = ['admin', 'super-admin', 'super_admin', 'owner', 'fulfillment_staff'].includes(decodedRole);

  if (isAdminUser && decoded.jti) {
    const AdminSession = (await import('../models/AdminSession.js')).default;
    const sessionDoc = await AdminSession.findOne({ jti: decoded.jti });
    const lastActivityAt = sessionDoc?.lastActivityAt || sessionDoc?.createdAt;
    if (
      !sessionDoc ||
      sessionDoc.isRevoked ||
      !sessionDoc.expiresAt ||
      Date.now() > sessionDoc.expiresAt.getTime() ||
      !lastActivityAt ||
      Date.now() - new Date(lastActivityAt).getTime() > SESSION_IDLE_TIMEOUT_MS
    ) {
      throw Object.assign(new Error('Session expired or was revoked. Please authenticate again.'), {
        code: 'SESSION_EXPIRED'
      });
    }
    AdminSession.updateOne({ jti: decoded.jti }, { $set: { lastActivityAt: new Date() } }).catch(console.error);
  } else if (!isAdminUser && decoded.jti) {
    const CustomerSession = (await import('../models/CustomerSession.js')).default;
    const sessionDoc = await CustomerSession.findOne({ jti: decoded.jti, userId: decoded.userId });
    const lastActivityAt = sessionDoc?.lastActivityAt || sessionDoc?.createdAt;
    if (
      !sessionDoc ||
      sessionDoc.isRevoked ||
      !sessionDoc.expiresAt ||
      Date.now() > sessionDoc.expiresAt.getTime() ||
      !lastActivityAt ||
      Date.now() - new Date(lastActivityAt).getTime() > SESSION_IDLE_TIMEOUT_MS
    ) {
      throw Object.assign(new Error('Session expired or was revoked. Please authenticate again.'), {
        code: 'SESSION_EXPIRED'
      });
    }
    CustomerSession.updateOne({ jti: decoded.jti }, { $set: { lastActivityAt: new Date() } }).catch(console.error);
  }

  req.user = {
    _id: decoded.userId,
    id: decoded.userId,
    email: decoded.email || '',
    firstName: decoded.firstName || '',
    lastName: decoded.lastName || '',
    role: decodedRole,
    userType: isAdminUser ? 'admin' : 'customer',
    tokenVersion: decoded.tokenVersion || 0,
    twoFactorEnabled: !!decoded.twoFactorEnabled,
    isActive: true,
    isVerified: true,
    jti: decoded.jti || null
  };
};

/**
 * Zero-Trust Authenticate Middleware
 * Extracts and verifies JWT strictly on the server.
 * Deny-by-default: If token is missing, invalid, expired, or tampered, returns 401.
 * Identity & role are established ONLY from the verified token.
 */
export const authenticate = asyncHandler(async (req, res, next) => {
  if (!process.env.JWT_SECRET) {
    console.error('❌ JWT_SECRET is not configured in auth middleware');
    return res.status(500).json({
      success: false,
      message: 'Server configuration error - JWT_SECRET missing'
    });
  }

  const token = getRequestAccessToken(req);

  if (!token) {
    return res.status(401).json({
      success: false,
      code: 'UNAUTHENTICATED',
      message: 'Not authorized, no valid session token provided'
    });
  }

  try {
    await setAuthenticatedUser(req, token);
    return next();
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      return res.status(401).json({
        success: false,
        code: 'ACCESS_TOKEN_EXPIRED',
        message: 'Access token has expired'
      });
    }
    if (error.code === 'SESSION_FINGERPRINT_MISMATCH') {
      return res.status(401).json({
        success: false,
        code: error.code,
        message: error.message
      });
    }
    if (error.code === 'SESSION_EXPIRED') {
      return res.status(401).json({
        success: false,
        code: error.code,
        message: error.message
      });
    }
    return res.status(401).json({
      success: false,
      code: 'INVALID_TOKEN',
      message: 'Invalid or tampered authentication token'
    });
  }
});

export const optionalAuth = asyncHandler(async (req, res, next) => {
  req.user = undefined;
  const token = getRequestAccessToken(req);
  if (token) {
    if (!process.env.JWT_SECRET) {
      return res.status(500).json({
        success: false,
        message: 'Server configuration error - JWT_SECRET missing'
      });
    }
    try {
      await setAuthenticatedUser(req, token);
      return next();
    } catch (error) {
      if (
        error.name === 'JsonWebTokenError' ||
        error.name === 'TokenExpiredError' ||
        error.name === 'NotBeforeError' ||
        error.code === 'SESSION_FINGERPRINT_MISMATCH' ||
        error.code === 'SESSION_EXPIRED'
      ) {
        req.user = undefined;
      } else {
        return next(error);
      }
      if (error.code === 'SESSION_FINGERPRINT_MISMATCH') {
        console.warn('Optional customer authentication rejected a mismatched session fingerprint.');
      }
    }
  }

  const tokenForGuest = ensureGuestCartToken(req, res);
  req.guest = { token: tokenForGuest };
  return next();
});

/**
 * Deny-By-Default Role Authorization Middleware
 * Verifies req.user role against permitted roles.
 * Returns 401 if unauthenticated, 403 if wrong role.
 */
export const authorizeRoles = (...allowedRoles) => {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        code: 'UNAUTHENTICATED',
        message: 'Authentication required. No session found.'
      });
    }

    const userRole = (req.user.role || '').toLowerCase();
    const normalizedAllowed = allowedRoles.map(r => r.toLowerCase().replace('_', '-'));
    const normalizedUserRole = userRole.replace('_', '-');

    // Role hierarchy / equivalence check
    const isAllowed = normalizedAllowed.includes(normalizedUserRole) ||
      (normalizedUserRole === 'super-admin' && normalizedAllowed.includes('admin')) ||
      (normalizedUserRole === 'owner' && normalizedAllowed.includes('admin'));

    if (!isAllowed) {
      console.warn(`⛔ Unauthorized access attempt to ${req.originalUrl} by ${req.user.email} (Role: ${userRole})`);
      return res.status(403).json({
        success: false,
        code: 'FORBIDDEN',
        message: `Forbidden: Access denied. Required role: [${allowedRoles.join(', ')}]`
      });
    }

    // Mandatory 2FA TOTP check for administrative routes
    const isAdminRole = ['admin', 'super-admin', 'super_admin', 'owner'].includes(userRole);
    if (isAdminRole && process.env.ENFORCE_MANDATORY_MFA === 'true' && !req.user.twoFactorEnabled) {
      console.warn(`🚨 [2FA MANDATORY LOCKOUT] Blocked administrative access attempt for: ${req.user.email}`);
      return res.status(403).json({
        success: false,
        code: 'MFA_REQUIRED',
        message: 'Security Restriction: Two-Factor Authentication (2FA) is required to access administrative routes.'
      });
    }

    next();
  };
};

/**
 * Endpoint token validation helper
 */
export const validateToken = asyncHandler(async (req, res) => {
  let token = null;
  const authScope = (req.headers['x-auth-scope'] || '').toLowerCase();

  if (req.cookies) {
    if (authScope === 'admin') {
      token = req.cookies[ADMIN_ACCESS_COOKIE] || req.cookies.token;
    } else {
      token = req.cookies[CUSTOMER_ACCESS_COOKIE] || req.cookies.token;
    }
  }

  if (!token && req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
    token = req.headers.authorization.split(' ')[1];
  }

  if (!token) {
    return res.status(401).json({
      success: false,
      message: 'No token provided'
    });
  }

  try {
    const decoded = verifyAccessToken(token);
    const decodedRole = (decoded.role || 'customer').toLowerCase();
    const isAdminUser = ['admin', 'super-admin', 'super_admin', 'owner'].includes(decodedRole);

    res.json({
      success: true,
      message: 'Token is valid',
      user: {
        id: decoded.userId,
        _id: decoded.userId,
        email: decoded.email || '',
        userType: isAdminUser ? 'admin' : 'customer',
        role: decodedRole,
        firstName: decoded.firstName || '',
        lastName: decoded.lastName || ''
      }
    });
  } catch (error) {
    res.status(401).json({
      success: false,
      message: error.name === 'TokenExpiredError' ? 'Token expired' : 'Invalid token'
    });
  }
});

// Backward-compatible aliases
export const protect = authenticate;
export const admin = authorizeRoles('admin', 'super-admin', 'super_admin', 'owner', 'fulfillment_staff');
