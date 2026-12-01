// queues/index.js
import { Queue } from 'bullmq';
import { redisClient, isRedisConnected } from '../config/redis.js';

// Setup connection options for BullMQ queues by reusing the shared client or connection properties
const connection = redisClient;

// Mock Queue class for fallback in development when Redis is disabled/offline
class MockQueue {
  constructor(name) {
    this.name = name;
    this.counts = { active: 0, waiting: 0, completed: 0, failed: 0 };
  }

  async add(name, data, opts) {
    console.log(`[MockQueue] Redis offline. Simulated enqueueing job on ${this.name}: ${name}`);
    const jobId = `mock-job-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    
    // Increment waiting count
    this.counts.waiting++;
    
    // Simulate progression of background job
    // Move to active after a brief delay (0.5 to 1.0 seconds)
    setTimeout(() => {
      if (this.counts.waiting > 0) {
        this.counts.waiting--;
        this.counts.active++;
      }
      
      // Move to completed or failed after processing time (1.5 to 3.0 seconds)
      setTimeout(() => {
        if (this.counts.active > 0) {
          this.counts.active--;
          
          // Simulate minor failure rate (approx 5%)
          const isFailed = Math.random() < 0.05;
          if (isFailed) {
            this.counts.failed++;
            console.log(`❌ [MockQueue] Simulated job ${jobId} failed on ${this.name}`);
          } else {
            this.counts.completed++;
            console.log(`✅ [MockQueue] Simulated job ${jobId} completed successfully on ${this.name}`);
          }
        }
      }, 1500 + Math.random() * 1500);

    }, 500 + Math.random() * 500);
    
    return { id: jobId };
  }

  async getJobCounts() {
    return { ...this.counts };
  }
}

const useRealQueues = redisClient && (isRedisConnected || process.env.NODE_ENV === 'production');

export let emailQueue;
export let subscriptionQueue;
export let retryQueue;
export let callbackDLQ;
export let stkReconcileQueue;
export let smsQueue;

if (useRealQueues) {
  console.log('🚀 [BullMQ] Initializing real Redis queues...');
  emailQueue = new Queue('emailQueue', { 
    connection,
    defaultJobOptions: {
      attempts: 3,
      backoff: {
        type: 'exponential',
        delay: 5000,
      },
      removeOnComplete: true,
      removeOnFail: false,
    }
  });

  subscriptionQueue = new Queue('subscriptionQueue', {
    connection,
    defaultJobOptions: {
      attempts: 3,
      backoff: {
        type: 'exponential',
        delay: 10000,
      },
      removeOnComplete: true,
      removeOnFail: false,
    }
  });

  retryQueue = new Queue('retryQueue', {
    connection,
    defaultJobOptions: {
      attempts: 1, // Handled manually with custom backoff/delays (2, 8, 20 mins)
      removeOnComplete: true,
      removeOnFail: false,
    }
  });

  /**
   * callbackDLQ — Dead Letter Queue for failed M-Pesa webhook callbacks.
   *
   * When the webhook handler throws an exception, the raw payload is enqueued
   * here instead of surfacing a 500 to Safaricom. The dlqWorker retries up to
   * 3 times with exponential backoff (1 min → 5 min → 15 min). On exhaustion,
   * all active admin accounts receive an emergency alert email.
   *
   * removeOnFail: false — failed DLQ jobs are kept in Redis indefinitely for
   * manual inspection and forensic recovery.
   */
  callbackDLQ = new Queue('callbackDLQ', {
    connection,
    defaultJobOptions: {
      attempts: 3,
      backoff: {
        type: 'exponential',
        delay: 60 * 1000, // 1 min → 5 min → 15 min
      },
      removeOnComplete: true,
      removeOnFail: false, // Keep exhausted jobs for manual review
    }
  });

  stkReconcileQueue = new Queue('stkReconcileQueue', {
    connection,
    defaultJobOptions: {
      attempts: 2,
      backoff: {
        type: 'fixed',
        delay: 30 * 1000
      },
      removeOnComplete: true,
      removeOnFail: false
    }
  });

  smsQueue = new Queue('smsQueue', {
    connection,
    defaultJobOptions: {
      attempts: 3,
      backoff: {
        type: 'exponential',
        delay: 5000
      },
      removeOnComplete: true,
      removeOnFail: false
    }
  });

  console.log('🚀 [BullMQ] Real queues initialized successfully (Email • Subscription • STK Retry • STK Reconcile • SMS • Callback DLQ)');
} else {
  console.warn('⚠️  [BullMQ] Redis is offline. Initializing MockQueues for development fallback.');
  emailQueue = new MockQueue('emailQueue');
  subscriptionQueue = new MockQueue('subscriptionQueue');
  retryQueue = new MockQueue('retryQueue');
  callbackDLQ = new MockQueue('callbackDLQ');
  stkReconcileQueue = new MockQueue('stkReconcileQueue');
  smsQueue = new MockQueue('smsQueue');
}

