// middleware/mpesaWebhookAuth.js
import dotenv from 'dotenv';
import rateLimit from 'express-rate-limit';
import { RedisStore } from 'rate-limit-redis';
import { redisClient, isRedisConnected } from '../config/redis.js';

dotenv.config();

// Safaricom published production IP ranges for Daraja callbacks
const SAFARICOM_IPS = [
  '196.201.214.200', '196.201.214.206', '196.201.214.207', '196.201.214.208',
  '196.201.213.114', '196.201.213.44',
  '196.201.212.127', '196.201.212.138', '196.201.212.129', '196.201.212.136', '196.201.212.74', '196.201.212.69'
];

const isSafaricomIP = (ip) => {
  if (!ip) return false;
  
  // Normalize IPv6 mapped IPv4 addresses (e.g. ::ffff:196.201.214.200)
  let cleanIP = ip.trim();
  if (cleanIP.startsWith('::ffff:')) {
    cleanIP = cleanIP.substring(7);
  }

  // Exact match
  if (SAFARICOM_IPS.includes(cleanIP)) return true;

  // Subnet/Range check for Safaricom blocks: 196.201.212.0/24, 196.201.213.0/24, 196.201.214.0/24
  if (cleanIP.startsWith('196.201.212.') || 
      cleanIP.startsWith('196.201.213.') || 
      cleanIP.startsWith('196.201.214.')) {
    return true;
  }

  return false;
};

export const mpesaWebhookAuth = (req, res, next) => {
  // Express resolves req.ip using the configured trusted proxy chain.
  const forwardedFirst = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const ip = req.ip || forwardedFirst || req.socket.remoteAddress || '';
  const isNonProduction = process.env.NODE_ENV !== 'production';
  const isSandboxMpesa = String(process.env.MPESA_ENVIRONMENT || '').trim().toLowerCase() === 'sandbox';
  const allowBypass =
    isSandboxMpesa ||
    process.env.MPESA_ALLOW_ALL_CALLBACK_IPS === 'true' ||
    (isNonProduction &&
      (process.env.NODE_ENV === 'development' ||
        process.env.NODE_ENV === 'test' ||
        process.env.BYPASS_IP_CHECK === 'true'));

  console.log(`📡 [M-Pesa Webhook Auth] incoming request from IP: ${ip} (Bypass: ${allowBypass}, Env: ${process.env.MPESA_ENVIRONMENT || 'unset'})`);

  if (!isSafaricomIP(ip) && !isSafaricomIP(forwardedFirst)) {
    if (allowBypass) {
      console.warn(`⚠️ [M-Pesa Webhook Auth] BYPASSED IP verification for: ${ip}`);
      return next();
    }
    console.error(`🚫 [M-Pesa Webhook Auth] BLOCKED unauthorized callback attempt from IP: ${ip}`);
    return res.status(403).json({ 
      success: false, 
      message: 'Access Forbidden: Client IP not authorized' 
    });
  }

  next();
};

/**
 * mpesaCallbackRateLimiter
 * 
 * Rate limits the M-Pesa callback route to 20 requests per IP per 60 seconds.
 * Safaricom's production system sends at most 1 callback per transaction — this
 * allows generous burst (20) while completely blocking flood attacks.
 *
 * Uses Redis store when Redis is live (shared across all server instances).
 * Falls back to in-memory store in development / Redis-offline environments.
 *
 * Returns a Daraja-compatible JSON body on 429 so Safaricom can parse the
 * error response correctly if it ever receives one.
 */
const buildRateLimiter = () => {
  const useRedis = redisClient && (isRedisConnected || process.env.NODE_ENV === 'production');

  const options = {
    windowMs: 60 * 1000, // 60-second window
    max: 20,             // Max 20 requests per IP per window
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => req.ip || 'unknown',
    handler: (req, res) => {
      console.warn(`🚦 [M-Pesa Rate Limiter] 429 Too Many Requests from IP: ${req.ip}`);
      return res.status(429).json({
        ResultCode: 1,
        ResultDesc: 'Rate limit exceeded. Too many requests from this IP address.'
      });
    }
  };

  if (useRedis) {
    options.store = new RedisStore({
      sendCommand: (...args) => redisClient.call(...args),
      prefix: 'mpesa_rl:'
    });
    console.log('🚀 [M-Pesa Rate Limiter] Redis-backed rate limiter initialized');
  } else {
    console.warn('⚠️ [M-Pesa Rate Limiter] Redis offline — using in-memory rate limit store');
  }

  return rateLimit(options);
};

export const mpesaCallbackRateLimiter = buildRateLimiter();

export default mpesaWebhookAuth;
