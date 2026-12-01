// workers/retryWorker.js
import { Worker } from 'bullmq';
import redisClient from '../config/redis.js';

// Setup connection options for BullMQ
const connection = redisClient;

export const startRetryWorker = () => {
  const worker = new Worker('retryQueue', async (job) => {
    if (job.name === 'stkRetry') {
      console.warn(
        `Skipped legacy automatic STK retry job ${job.id}; payment prompts now require a customer retry after a definitive failure.`
      );
      return { skipped: true, reason: 'manual-retry-required' };
    }
    console.warn(`Skipped unsupported retry job ${job.name} (${job.id}).`);
    return { skipped: true, reason: 'unsupported-job' };
  }, { 
    connection,
    concurrency: 5 // Run up to 5 retries concurrently
  });

  worker.on('completed', (job) => {
    console.log(`🎯 [STK Retry Worker] Job ${job.id} retry completed successfully.`);
  });

  worker.on('failed', (job, err) => {
    console.warn(`⚠️ [STK Retry Worker] Job ${job?.id} attempt registered failure: ${err.message}`);
  });

  console.log('📡 [STK Retry Worker] Worker thread listening on retryQueue');
  return worker;
};

export default startRetryWorker;
