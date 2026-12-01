import Redis from 'ioredis';
import dotenv from 'dotenv';

dotenv.config();

const isProduction = process.env.NODE_ENV === 'production';
const redisUrl = process.env.REDIS_URL;
let redisClient = null;
let isRedisConnected = false;

const shouldInitRedis = Boolean(redisUrl);

if (shouldInitRedis) {
  try {
    console.log(`🔗 Initializing Redis connection in lib/redis.js...`);
    redisClient = new Redis(redisUrl, {
      maxRetriesPerRequest: null, // Required by BullMQ to manage retries internally
      reconnectOnError: (err) => {
        const targetError = 'READONLY';
        if (err.message.slice(0, targetError.length) === targetError) {
          return true;
        }
        return false;
      },
      retryStrategy: (times) => {
        // Exponential backoff strategy up to 3 seconds max delay
        const delay = Math.min(times * 150, 3000);
        console.warn(`🔄 Redis reconnecting: attempt ${times}, delaying ${delay}ms`);
        return delay;
      }
    });

    redisClient.on('error', (err) => {
      isRedisConnected = false;
      console.error('[Redis] Connection error:', err);
    });

    redisClient.on('connect', () => {
      isRedisConnected = true;
      console.log('[Redis] Connected successfully');
    });

    redisClient.on('reconnecting', () => {
      isRedisConnected = false;
      console.log('[Redis] Reconnecting...');
    });

    redisClient.on('close', () => {
      isRedisConnected = false;
      console.warn('⚠️ Redis connection closed');
    });
  } catch (error) {
    console.error('❌ Redis client failed to initialize:', error.message);
  }
} else if (isProduction) {
  console.error('[Redis] REDIS_URL is required in production. Redis-backed features are unavailable.');
} else {
  console.warn('[Redis] Disabled: REDIS_URL is not configured; Redis-backed features are unavailable.');
}

/**
 * invalidateCatalog
 * - Dynamically scans and invalidates all product catalog cache keys.
 */
export const invalidateCatalog = async () => {
  if (redisClient && isRedisConnected) {
    try {
      const keys = await redisClient.keys('products:catalog:*');
      if (keys.length > 0) {
        await redisClient.del(keys);
        console.log(`🧹 Redis: Invalidated ${keys.length} product catalog cache keys:`, keys);
      }
    } catch (err) {
      console.error('❌ Redis: Invalidate catalog failed:', err.message);
    }
  }
};

export { redisClient, isRedisConnected };
export default redisClient;
