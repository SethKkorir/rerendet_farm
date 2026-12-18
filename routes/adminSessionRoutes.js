// routes/adminSessionRoutes.js — Admin Session Control & Super Admin Developer Overview
import express from 'express';
import asyncHandler from 'express-async-handler';
import mongoose from 'mongoose';
import { protect } from '../middleware/authMiddleware.js';
import { assertActiveAdmin } from '../middleware/assertActiveAdmin.js';
import { requirePermission } from '../middleware/permissions.js';
import AdminSession from '../models/AdminSession.js';
import User from '../models/User.js';
import Settings from '../models/Settings.js';
import { logActivity } from '../utils/activityLogger.js';
import { SESSION_IDLE_TIMEOUT_MS } from '../config/tokenConfig.js';
import { getMpesaConfiguration } from '../services/mpesaService.js';

const router = express.Router();

router.use(protect, assertActiveAdmin, requirePermission('settings.security'));

// GET /api/admin/sessions/developer-overview — Platform & runtime info for Super Admin (developer)
router.get('/developer-overview', requirePermission('system.settings'), asyncHandler(async (req, res) => {
  const activeSince = new Date(Date.now() - SESSION_IDLE_TIMEOUT_MS);

  const [
    activeSessionsCount,
    superAdminCount,
    adminCount,
    lockedAccountsCount,
    settings
  ] = await Promise.all([
    AdminSession.countDocuments({
      isRevoked: false,
      expiresAt: { $gt: new Date() },
      $or: [
        { lastActivityAt: { $gt: activeSince } },
        { lastActivityAt: { $exists: false }, createdAt: { $gt: activeSince } }
      ]
    }),
    User.countDocuments({ role: { $in: ['super-admin', 'super_admin'] }, isActive: { $ne: false } }),
    User.countDocuments({ role: { $in: ['admin', 'owner'] }, isActive: { $ne: false } }),
    User.countDocuments({ lockUntil: { $gt: new Date() } }),
    Settings.getSettings().catch(() => null)
  ]);

  let mpesaConfigured = false;
  try {
    const mpesa = getMpesaConfiguration();
    mpesaConfigured = Boolean(mpesa?.configured || (process.env.MPESA_CONSUMER_KEY && process.env.MPESA_SHORTCODE));
  } catch {
    mpesaConfigured = Boolean(process.env.MPESA_CONSUMER_KEY && process.env.MPESA_SHORTCODE);
  }

  const mem = process.memoryUsage();

  res.json({
    success: true,
    data: {
      nodeVersion: process.version,
      environment: process.env.NODE_ENV || 'development',
      uptimeSeconds: Math.floor(process.uptime()),
      memoryMb: Math.round(mem.rss / (1024 * 1024)),
      dbStatus: mongoose.connection?.readyState === 1 ? 'connected' : 'disconnected',
      maintenanceEnabled: Boolean(settings?.maintenance?.enabled),
      expectedBackAt: settings?.maintenance?.expectedBackAt || null,
      activeAdminSessionsCount: activeSessionsCount,
      adminCounts: {
        superAdmins: superAdminCount,
        admins: adminCount,
        lockedAccounts: lockedAccountsCount
      },
      mpesaConfigured,
      emailConfigured: Boolean(settings?.email?.enabled || process.env.EMAIL_USER)
    }
  });
}));

// GET /api/admin/sessions — Returns all active admin sessions
router.get('/', asyncHandler(async (req, res) => {
  const activeSince = new Date(Date.now() - SESSION_IDLE_TIMEOUT_MS);
  const sessions = await AdminSession.find({
    isRevoked: false,
    expiresAt: { $gt: new Date() },
    $or: [
      { lastActivityAt: { $gt: activeSince } },
      { lastActivityAt: { $exists: false }, createdAt: { $gt: activeSince } }
    ]
  })
    .populate('adminId', 'firstName lastName email role')
    .sort({ lastActivityAt: -1 });

  res.json({ success: true, data: sessions });
}));

// DELETE /api/admin/sessions/global/all — Super Admin kill switch: revoke ALL admin sessions across ALL accounts
router.delete('/global/all', requirePermission('admins.manage'), asyncHandler(async (req, res) => {
  const includeSelf = Boolean(req.body?.includeSelf || req.query?.includeSelf === 'true');
  const currentJti = req.user.jti;

  const sessionFilter = includeSelf
    ? { isRevoked: false }
    : { isRevoked: false, ...(currentJti ? { jti: { $ne: currentJti } } : { adminId: { $ne: req.user._id } }) };

  const result = await AdminSession.updateMany(sessionFilter, {
    $set: {
      isRevoked: true,
      revokedAt: new Date(),
      revokedBy: req.user._id
    }
  });

  // Also bump tokenVersion on all other admin/super-admin accounts so their JWTs are immediately invalidated
  const userFilter = includeSelf
    ? { userType: 'admin' }
    : { userType: 'admin', _id: { $ne: req.user._id } };

  await User.updateMany(userFilter, { $inc: { tokenVersion: 1 } });

  await logActivity(
    req,
    'REVOKE_ALL_ADMIN_SESSIONS_GLOBAL',
    `Super Admin ${req.user.email} revoked all admin sessions (${result.modifiedCount} sessions)`,
    req.user._id.toString(),
    {
      actionCategory: 'security_event',
      includeSelf,
      revokedCount: result.modifiedCount,
      actorRole: 'super_admin'
    }
  );

  res.json({
    success: true,
    message: `Revoked ${result.modifiedCount} active admin session(s) across all administrator accounts.`,
    data: { revokedCount: result.modifiedCount }
  });
}));

// DELETE /api/admin/sessions/mine/all — Terminate all other sessions for current admin
router.delete('/mine/all', asyncHandler(async (req, res) => {
  const currentJti = req.user.jti;

  const result = await AdminSession.updateMany(
    { adminId: req.user._id, jti: { $ne: currentJti }, isRevoked: false },
    {
      $set: {
        isRevoked: true,
        revokedAt: new Date(),
        revokedBy: req.user._id
      }
    }
  );

  await logActivity(req, 'REVOKE_ALL_SESSIONS', `Admin ${req.user.email} terminated all other sessions`, req.user._id.toString(), {
    actionCategory: 'security_event'
  });

  res.json({
    success: true,
    message: `Successfully terminated ${result.modifiedCount} other sessions.`
  });
}));

// DELETE /api/admin/sessions/:jti — Remote single session revocation
router.delete('/:jti', asyncHandler(async (req, res) => {
  const sessionDoc = await AdminSession.findOne({ jti: req.params.jti });

  if (!sessionDoc) {
    res.status(404);
    throw new Error('Session not found or already terminated.');
  }

  sessionDoc.isRevoked = true;
  sessionDoc.revokedAt = new Date();
  sessionDoc.revokedBy = req.user._id;

  await sessionDoc.save();

  await logActivity(req, 'REVOKE_SESSION', `Admin session with JTI ${req.params.jti} revoked by ${req.user.email}`, sessionDoc._id.toString(), {
    actionCategory: 'security_event'
  });

  res.json({ success: true, message: 'Session revoked successfully.' });
}));

export default router;
