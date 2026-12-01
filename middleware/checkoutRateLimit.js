// middleware/checkoutRateLimit.js
import rateLimit from 'express-rate-limit';
import { RedisStore } from 'rate-limit-redis';
import { redisClient, isRedisConnected } from '../config/redis.js';
import { getMpesaConfiguration } from '../services/mpesaService.js';

const isProd = process.env.NODE_ENV === 'production';
const useRedis = redisClient && (isRedisConnected || isProd);

let checkoutStore;
let paymentStore;

if (useRedis) {
  console.log('🛡️  Rate limiter: Using RedisStore');
  checkoutStore = new RedisStore({
    sendCommand: (...args) => redisClient.call(...args),
    prefix: 'rl:checkout:',
  });
  paymentStore = new RedisStore({
    sendCommand: (...args) => redisClient.call(...args),
    prefix: 'rl:payment:',
  });
} else {
  console.warn('⚠️  Rate limiter: Falling back to MemoryStore (Allowed in development only)');
}

// Rate limiter for public order tracking to prevent enumeration while allowing real-time tracking
export const trackingLimiter = rateLimit({
    windowMs: 10 * 60 * 1000, // 10 minutes
    max: 600, // 600 queries per 10 minutes (supports active real-time polling)
    skip: (req) => Boolean(req.query?.token || req.headers?.['x-order-access-token']),
    message: {
        success: false,
        message: 'Too many tracking requests. Please try again in a few minutes.'
    },
    standardHeaders: true,
    legacyHeaders: false
});

// Rate limiter for funnel events endpoint
export const eventLimiter = rateLimit({
    windowMs: 5 * 60 * 1000, // 5 minutes
    max: 120, // 120 events per 5 minutes per IP
    message: {
        success: false,
        message: 'Too many event tracking requests.'
    },
    standardHeaders: true,
    legacyHeaders: false
});

// Rate limiter for checkout draft & details endpoints
export const draftLimiter = rateLimit({
    windowMs: 10 * 60 * 1000, // 10 minutes
    max: 60, // 60 updates per 10 minutes per IP
    message: {
        success: false,
        message: 'Too many checkout updates. Please wait a moment.'
    },
    standardHeaders: true,
    legacyHeaders: false
});

// Rate limiter specifically for checkout endpoints
// Prevents rapid checkout attempts and potential fraud
export const checkoutLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 5, // Limit each user to 5 checkout attempts per window
    store: checkoutStore, // Will be undefined if using MemoryStore fallback
    message: {
        success: false,
        message: 'Too many checkout attempts. Please try again in 15 minutes.'
    },
    standardHeaders: true, // Return rate limit info in the `RateLimit-*` headers
    legacyHeaders: false, // Disable the `X-RateLimit-*` headers

    // Use user ID if authenticated, otherwise use IP
    keyGenerator: (req) => {
        return req.user?._id?.toString() || req.ip;
    },

    // Custom handler for when limit is exceeded
    handler: (req, res) => {
        console.warn(`⚠️ Rate limit exceeded for checkout: ${req.user?._id || req.ip}`);
        res.status(429).json({
            success: false,
            message: 'Too many checkout attempts from this account. Please wait 15 minutes and try again.',
            retryAfter: Math.ceil((req.rateLimit.resetTime - Date.now()) / 1000 / 60)
        });
    },

    // Skip rate limiting for successful requests to avoid penalizing legitimate users
    skip: (req) => {
        // Skip if in development mode
        return process.env.NODE_ENV === 'development' && !useRedis;
    }
});

// Stricter rate limit for payment processing
export const paymentLimiter = rateLimit({
    windowMs: 10 * 60 * 1000, // 10 minutes
    max: 3, // Only 3 payment attempts per window
    store: paymentStore, // Will be undefined if using MemoryStore fallback
    message: {
        success: false,
        message: 'Too many payment attempts. Please contact support if you need assistance.'
    },
    keyGenerator: (req) => {
        return req.user?._id?.toString() || req.ip;
    },
    skip: () => (
        (process.env.NODE_ENV === 'development' && !useRedis) ||
        !getMpesaConfiguration().configured
    )
});

// Strict rate limiter for payment reports (IP, Order, and Phone keys)
export const paymentReportLimiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: 10,
    store: paymentStore,
    message: {
        success: false,
        message: 'Too many payment report attempts. Please wait a few minutes before trying again.'
    },
    keyGenerator: (req) => {
        const orderId = req.params?.id || req.body?.orderId || req.body?.orderNumber || '';
        const phone = req.body?.customerPhone || req.body?.phone || '';
        const ip = req.ip || req.socket?.remoteAddress || 'unknown';
        return `report:${ip}:${orderId}:${phone}`;
    },
    standardHeaders: true,
    legacyHeaders: false
});

export default { checkoutLimiter, paymentLimiter, paymentReportLimiter };
