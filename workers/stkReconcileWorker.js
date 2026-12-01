// workers/stkReconcileWorker.js
import { Worker } from 'bullmq';
import PaymentTransaction from '../models/PaymentTransaction.js';
import Order from '../models/Order.js';
import { queryMpesaStkStatusService } from '../services/mpesaService.js';
import { processMpesaCallbackPayload } from '../services/mpesaPaymentLifecycle.js';
import {
  releaseOrderPayLock,
  releasePhonePromptGuard,
  getStkUnconfirmedTimeoutMs
} from '../controllers/paymentController.js';
import { recordFunnelEvent } from '../controllers/funnelController.js';
import { logPaymentEvent } from '../services/paymentAuditService.js';
import redisClient from '../config/redis.js';

const MPESA_DEFINITIVE_FAILURE_CODES = new Set(['1', '1032', '1037', '2001']);

// Backoff schedule for STK Query: ~75s (step 0 -> 1), ~3 min (step 1 -> 2), ~10 min (step 2 -> 3)
export const STK_SWEEP_BACKOFF_STEPS_MS = [
  75 * 1000,
  3 * 60 * 1000,
  10 * 60 * 1000
];

/**
 * Determines whether a non-terminal attempt is due for an STK Query at `nowMs`.
 */
export const isAttemptDueForSweepQuery = (attempt, nowMs = Date.now()) => {
  if (!attempt || !attempt.checkoutRequestId) return false;
  if (['SUCCESS', 'FAILED', 'CANCELLED'].includes(attempt.status)) return false;

  const step = Number(attempt.queryBackoffStep || 0);
  if (step >= STK_SWEEP_BACKOFF_STEPS_MS.length) return false;

  const createdAtMs = attempt.createdAt ? new Date(attempt.createdAt).getTime() : nowMs;
  const ageMs = nowMs - createdAtMs;
  const thresholdMs = STK_SWEEP_BACKOFF_STEPS_MS[step];

  return ageMs >= thresholdMs;
};

/**
 * Reconciles a single pending STK push attempt 60–90 seconds after initiation
 * if no callback has settled it yet.
 */
export const reconcileStkAttempt = async (
  { paymentId, checkoutRequestId },
  {
    findAttempt = async (id, chkId) => {
      if (id) return PaymentTransaction.findById(id);
      if (chkId) return PaymentTransaction.findOne({ provider: 'MPESA', checkoutRequestId: chkId });
      return null;
    },
    queryStk = queryMpesaStkStatusService,
    settleCallback = processMpesaCallbackPayload,
    unlockOrder = releaseOrderPayLock,
    unlockPhone = releasePhonePromptGuard
  } = {}
) => {
  const attempt = await findAttempt(paymentId, checkoutRequestId);
  if (!attempt) {
    return { status: 'NOT_FOUND' };
  }

  // Already settled by webhook callback
  if (['SUCCESS', 'FAILED', 'CANCELLED'].includes(attempt.status)) {
    return { status: attempt.status, alreadySettled: true };
  }

  const chkId = attempt.checkoutRequestId || checkoutRequestId;
  if (!chkId) {
    return { status: attempt.status, skipped: 'missing-checkout-id' };
  }

  const queryResult = await queryStk(chkId);
  const resultCode = String(queryResult?.ResultCode ?? '');
  const callbackMetadata =
    queryResult?.Body?.stkCallback?.CallbackMetadata ||
    queryResult?.CallbackMetadata;

  attempt.queryBackoffStep = Number(attempt.queryBackoffStep || 0) + 1;
  attempt.lastQueriedAt = new Date();

  if (resultCode === '0') {
    const receiptItem = callbackMetadata?.Item?.find(i => i.Name === 'MpesaReceiptNumber')?.Value;
    const phoneItem = callbackMetadata?.Item?.find(i => i.Name === 'PhoneNumber')?.Value;
    const amountItem = callbackMetadata?.Item?.find(i => i.Name === 'Amount')?.Value;

    const synthesizedMetadata = Array.isArray(callbackMetadata?.Item)
      ? callbackMetadata
      : {
          Item: [
            { Name: 'Amount', Value: Number(amountItem) || attempt.expectedAmount || attempt.amount },
            { Name: 'MpesaReceiptNumber', Value: receiptItem || chkId },
            { Name: 'TransactionDate', Value: Date.now() },
            { Name: 'PhoneNumber', Value: phoneItem || attempt.phoneNumber }
          ]
        };

    const callbackPayload = queryResult?.Body?.stkCallback
      ? queryResult
      : {
          Body: {
            stkCallback: {
              MerchantRequestID: attempt.merchantRequestId,
              CheckoutRequestID: chkId,
              ResultCode: 0,
              ResultDesc: queryResult.ResultDesc || 'Confirmed by delayed STK reconcile job',
              CallbackMetadata: synthesizedMetadata
            }
          }
        };
    await settleCallback(callbackPayload, 'stk-reconcile-job');
    if (attempt.order) await unlockOrder(String(attempt.order));
    if (attempt.phoneNumber) await unlockPhone(attempt.phoneNumber, String(attempt.order || ''));
    return { status: 'SUCCESS', settledBy: 'query-callback' };
  }

  if (MPESA_DEFINITIVE_FAILURE_CODES.has(resultCode)) {
    const terminalStatus = resultCode === '1032' ? 'CANCELLED' : 'FAILED';
    const failPayload = {
      Body: {
        stkCallback: {
          MerchantRequestID: attempt.merchantRequestId || 'reconcile',
          CheckoutRequestID: chkId,
          ResultCode: Number(resultCode),
          ResultDesc: queryResult?.ResultDesc || 'Payment failed or timed out'
        }
      }
    };
    await settleCallback(failPayload, 'stk-reconcile-job');
    if (attempt.order) await unlockOrder(String(attempt.order));
    if (attempt.phoneNumber) await unlockPhone(attempt.phoneNumber, String(attempt.order || ''));
    return { status: terminalStatus, resultCode: Number(resultCode) };
  }

  await attempt.save();
  return { status: 'PENDING', resultCode };
};

/**
 * Minute sweeper & startup recovery job:
 * 1. Scans non-terminal attempts older than 75s.
 * 2. Runs STK Query at ~75s, ~3m, and ~10m backoff steps when CheckoutRequestID exists.
 * 3. Moves attempts older than STK_UNCONFIRMED_TIMEOUT_MS (default 10m) into REVIEW,
 *    notifies admin, and records payment_unconfirmed.
 */
export const sweepPendingStkAttempts = async ({
  nowMs = Date.now(),
  unconfirmedTimeoutMs = getStkUnconfirmedTimeoutMs(),
  loadCandidates,
  reconcileFn = reconcileStkAttempt,
  notifyAdmin = async (msg, meta) => {
    try {
      const { createAlert } = await import('../models/AdminAlert.js');
      await createAlert('warning', 'payment_review', msg, meta);
    } catch {}
  }
} = {}) => {
  const minAgeCutoff = new Date(nowMs - STK_SWEEP_BACKOFF_STEPS_MS[0]);
  const candidates = loadCandidates
    ? await loadCandidates(minAgeCutoff)
    : await PaymentTransaction.find({
        provider: 'MPESA',
        status: { $in: ['INITIATING', 'PENDING', 'PROCESSING', 'UNKNOWN', 'RECONCILIATION_REQUIRED'] },
        createdAt: { $lte: minAgeCutoff }
      }).limit(100);

  const summary = {
    scanned: candidates.length,
    queried: 0,
    settled: 0,
    movedToReview: 0
  };

  for (const attempt of candidates) {
    try {
      const createdAtMs = attempt.createdAt ? new Date(attempt.createdAt).getTime() : nowMs;
      const ageMs = nowMs - createdAtMs;

      // 1. Run STK Query if CheckoutRequestID exists and current backoff step is due
      if (attempt.checkoutRequestId && isAttemptDueForSweepQuery(attempt, nowMs)) {
        summary.queried += 1;
        try {
          const res = await reconcileFn({
            paymentId: attempt._id,
            checkoutRequestId: attempt.checkoutRequestId
          });
          if (['SUCCESS', 'FAILED', 'CANCELLED'].includes(res?.status)) {
            summary.settled += 1;
            continue;
          }
        } catch (queryErr) {
          attempt.queryBackoffStep = Number(attempt.queryBackoffStep || 0) + 1;
          attempt.lastQueriedAt = new Date(nowMs);
          await attempt.save();
        }
      }

      // 2. If still non-terminal after STK_UNCONFIRMED_TIMEOUT_MS (10 min), move to REVIEW
      if (ageMs >= unconfirmedTimeoutMs && attempt.reconciliationState !== 'REVIEW') {
        attempt.status = 'RECONCILIATION_REQUIRED';
        attempt.reconciliationState = 'REVIEW';
        attempt.reconciliationNote =
          attempt.reconciliationNote ||
          'M-Pesa payment remained unconfirmed after 10 minutes. Moved to admin review.';
        await attempt.save();
        summary.movedToReview += 1;

        const sessionId = attempt.metadata?.sessionId;
        if (sessionId) {
          recordFunnelEvent({ sessionId, event: 'payment_unconfirmed' }).catch(() => {});
        }

        let orderNumber = null;
        if (attempt.order) {
          try {
            const ord = await Order.findById(attempt.order).select('orderNumber').lean();
            orderNumber = ord?.orderNumber || null;
          } catch {}
        }

        await notifyAdmin(
          `M-Pesa payment unconfirmed after 10 minutes for Order #${orderNumber || attempt.order}. Moved to REVIEW.`,
          {
            orderId: attempt.order,
            orderNumber,
            paymentId: attempt._id,
            checkoutRequestId: attempt.checkoutRequestId || null
          }
        );

        logPaymentEvent({
          event: 'PAYMENT_REVIEW_REQUIRED',
          checkoutRequestId: attempt.checkoutRequestId || null,
          provider: 'MPESA',
          orderId: attempt.order || null,
          orderNumber,
          amount: attempt.expectedAmount ?? attempt.amount,
          error: attempt.reconciliationNote
        });
      }
    } catch (err) {
      console.warn('[STK Sweeper] Error processing attempt:', err.message);
    }
  }

  return summary;
};

let sweeperIntervalRef = null;

export const startStkReconcileWorker = ({ runOnStart = true } = {}) => {
  if (runOnStart) {
    sweepPendingStkAttempts().catch((err) =>
      console.warn('⚠️ [STK Sweeper] Startup sweep warning:', err.message)
    );
  }

  if (!sweeperIntervalRef) {
    sweeperIntervalRef = setInterval(() => {
      sweepPendingStkAttempts().catch((err) =>
        console.warn('⚠️ [STK Sweeper] Minute sweep warning:', err.message)
      );
    }, 60 * 1000);
    if (sweeperIntervalRef.unref) sweeperIntervalRef.unref();
  }

  if (!redisClient) return null;
  const worker = new Worker(
    'stkReconcileQueue',
    async (job) => reconcileStkAttempt(job.data),
    { connection: redisClient, concurrency: 5 }
  );

  worker.on('failed', (job, err) => {
    console.warn(`⚠️ [STK Reconcile Worker] Job ${job?.id} failed: ${err.message}`);
  });

  return worker;
};

export default {
  STK_SWEEP_BACKOFF_STEPS_MS,
  isAttemptDueForSweepQuery,
  reconcileStkAttempt,
  sweepPendingStkAttempts,
  startStkReconcileWorker
};
