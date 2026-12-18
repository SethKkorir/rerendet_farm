import asyncHandler from 'express-async-handler';
import jwt from 'jsonwebtoken';
import User from '../models/User.js';
import Settings from '../models/Settings.js';
import connectDB from '../config/db.js';
import { isAdminRole } from '../config/permissionsConfig.js';

/**
 * Invalidate cached maintenance status immediately when toggled by Super Admin.
 */
export const invalidateMaintenanceCache = () => {
    maintenanceMode.cache = null;
};

/**
 * Middleware to enforce Maintenance Mode safely:
 * - Allows admin & super_admin logins and all /api/admin routes
 * - ALWAYS keeps payment callbacks, webhooks, and status endpoints open so in-flight payments still confirm orders
 * - Blocks storefront traffic, new checkouts, and new payment initiations with HTTP 503 + Retry-After
 */
const maintenanceMode = asyncHandler(async (req, res, next) => {
    const fullPath = (req.baseUrl + req.path).replace(/\/$/, '');

    const adminSegment = process.env.ADMIN_PATH_SEGMENT || 'admin';

    // 1. Always allow fundamental bypasses AND in-flight payment callbacks/status endpoints
    const bypassPaths = [
        '/api/admin',
        `/api/auth/${adminSegment}`,
        '/api/auth/admin',
        '/api/auth/2fa/verify',
        '/api/auth/2fa/verify-backup',
        '/api/auth/refresh',
        '/api/auth/me',
        '/api/settings/public',
        '/api/settings/super-gate',
        '/api/emergency',
        '/api/locations',
        '/api/health',
        '/api/public/heartbeat',
        '/api/cron',
        // Payment callbacks, webhooks, and status checks MUST stay open during maintenance
        '/api/payments/mpesa/callback',
        '/api/payments/callback',
        '/api/payments/webhook',
        '/api/payments/mpesa/status'
    ];

    const isPaymentStatusPath = /^\/api\/payments\/[^/]+\/status$/i.test(fullPath);

    if (isPaymentStatusPath || bypassPaths.some(path => fullPath === path || fullPath.startsWith(`${path}/`) || fullPath.includes(path))) {
        return next();
    }

    // Ensure database connection is ready
    try {
        await connectDB();
    } catch (dbErr) {
        console.error('⚠️ Critical: Database connection could not be established in maintenance middleware:', dbErr.message);
    }

    // 2. Fetch settings (short 15s cache so toggles take effect fast)
    let settings = maintenanceMode.cache?.data;
    const cacheAge = Date.now() - (maintenanceMode.cache?.timestamp || 0);

    if (!settings || cacheAge > 15000) {
        try {
            settings = await Settings.getSettings();
            maintenanceMode.cache = { data: settings, timestamp: Date.now() };
        } catch (err) {
            console.error('⚠️ Could not fetch settings for maintenance check:', err.message || err);
            if (maintenanceMode.cache?.data) {
                settings = maintenanceMode.cache.data;
            } else {
                return next();
            }
        }
    }

    if (!settings?.maintenance || !settings.maintenance.enabled) {
        return next();
    }

    // 3. Allow authenticated admins & super_admins to bypass storefront locks
    let isAdmin = false;
    let token = null;

    if (req.cookies && (req.cookies.admin_token || req.cookies.token)) {
        token = req.cookies.admin_token || req.cookies.token;
    } else if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
        token = req.headers.authorization.split(' ')[1];
    }

    if (token) {
        try {
            const decoded = jwt.verify(token, process.env.JWT_SECRET);
            const userId = decoded.userId || decoded.id;
            if (userId) {
                const user = await User.findById(userId).select('role userType isActive');
                if (user && user.isActive !== false && isAdminRole(user)) {
                    isAdmin = true;
                    req.user = user;
                }
            }
        } catch {
            // Invalid or expired token — treat as guest
        }
    }

    // 4. Block everyone else (storefront, new checkouts, new payment requests) with HTTP 503 + Retry-After
    if (!isAdmin) {
        const expectedBackAt = settings.maintenance.expectedBackAt || null;
        let retryAfterSeconds = 1800; // default 30 minutes
        if (expectedBackAt) {
            const diffSec = Math.ceil((new Date(expectedBackAt).getTime() - Date.now()) / 1000);
            if (diffSec > 60) retryAfterSeconds = diffSec;
        }
        res.set('Retry-After', String(retryAfterSeconds));

        return res.status(503).json({
            success: false,
            maintenance: true,
            downtime: true,
            expectedBackAt,
            retryAfter: retryAfterSeconds,
            message: settings.maintenance.message || 'The system is currently undergoing scheduled maintenance and is temporarily offline. We apologize for the inconvenience.',
            storeName: settings.store?.name || 'Rerendet Coffee'
        });
    }

    next();
});

export default maintenanceMode;
