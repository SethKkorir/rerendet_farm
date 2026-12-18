// routes/adminAuditRoutes.js — Append-Only Audit Log with Filters & CSV Export
import express from 'express';
import asyncHandler from 'express-async-handler';
import { protect } from '../middleware/authMiddleware.js';
import { assertActiveAdmin } from '../middleware/assertActiveAdmin.js';
import { requirePermission, can } from '../middleware/permissions.js';
import { isSuperAdminRole } from '../config/permissionsConfig.js';
import ActivityLog from '../models/ActivityLog.js';

const router = express.Router();

// Super Admin holds `audit.view`; Business Admins hold `audit.view_business` (filtered view)
router.use(protect, assertActiveAdmin, requirePermission('audit.view_business'));

const buildAuditFilter = (req) => {
  const { adminId, action, actionCategory, orderId, startDate, endDate, search } = req.query;
  const filter = {};

  if (adminId) filter.admin = adminId;
  if (action && action !== 'all') filter.action = action;
  if (actionCategory) filter['details.actionCategory'] = actionCategory;
  if (orderId) filter.entityId = orderId;

  // Non-super-admin (business admins) see business actions only (exclude platform/super-admin debug events)
  if (!isSuperAdminRole(req.user) && !can(req.user, 'audit.view')) {
    filter.action = filter.action || {
      $nin: ['SUPER_ADMIN_FINANCE_READ', 'MAINTENANCE_TOGGLE', 'GATEWAY_SETTINGS_UPDATE']
    };
  }

  if (search && search.trim()) {
    const s = search.trim();
    filter.$or = [
      { action: { $regex: s, $options: 'i' } },
      { entityName: { $regex: s, $options: 'i' } },
      { ipAddress: { $regex: s, $options: 'i' } }
    ];
  }

  if (startDate || endDate) {
    filter.createdAt = {};
    if (startDate) filter.createdAt.$gte = new Date(startDate);
    if (endDate) {
      const eDate = new Date(endDate);
      eDate.setHours(23, 59, 59, 999);
      filter.createdAt.$lte = eDate;
    }
  }

  return filter;
};

// GET /api/admin/audit-log
router.get('/', asyncHandler(async (req, res) => {
  const { page = 1, limit = 50 } = req.query;
  const filter = buildAuditFilter(req);
  const skip = (parseInt(page, 10) - 1) * parseInt(limit, 10);

  const [logs, total] = await Promise.all([
    ActivityLog.find(filter)
      .populate('admin', 'firstName lastName email role')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(parseInt(limit, 10)),
    ActivityLog.countDocuments(filter)
  ]);

  res.json({
    success: true,
    data: {
      logs,
      pagination: {
        page: parseInt(page, 10),
        limit: parseInt(limit, 10),
        total,
        pages: Math.ceil(total / parseInt(limit, 10)) || 1
      }
    }
  });
}));

// GET /api/admin/audit-log/export — Append-only Audit Log CSV Export
router.get('/export', asyncHandler(async (req, res) => {
  const filter = buildAuditFilter(req);
  const logs = await ActivityLog.find(filter)
    .populate('admin', 'firstName lastName email role')
    .sort({ createdAt: -1 })
    .limit(5000)
    .lean();

  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const headers = ['Timestamp', 'Actor Email', 'Actor Role', 'Action', 'Target Type', 'Target ID', 'Target Name', 'IP Address', 'Details'];
  const rows = logs.map((l) => [
    l.createdAt ? new Date(l.createdAt).toISOString() : '',
    l.admin?.email || l.details?.actorEmail || l.details?.actor || 'System',
    l.actorRole || l.admin?.role || '',
    l.action || '',
    l.targetType || l.details?.targetType || '',
    l.entityId || '',
    l.entityName || '',
    l.ipAddress || '',
    l.details ? JSON.stringify(l.details) : ''
  ]);

  const csv = [headers.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))].join('\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="audit-log-${new Date().toISOString().split('T')[0]}.csv"`);
  res.send(csv);
}));

export default router;
