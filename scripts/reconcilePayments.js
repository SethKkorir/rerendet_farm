/**
 * Reconciles durable M-Pesa attempts and callback records.
 * A gateway query without receipt, amount, and phone metadata cannot settle an order.
 */

import Order from '../models/Order.js';
import PaymentTransaction from '../models/PaymentTransaction.js';
import { queryMpesaStkStatusService } from '../services/mpesaService.js';
import {
  processMpesaCallbackPayload,
  processPendingMpesaCallbacks
} from '../services/mpesaPaymentLifecycle.js';
import { logPaymentEvent } from '../services/paymentAuditService.js';

const RECONCILIATION_THRESHOLD_MINUTES = 15;
const REVIEW_AFTER_MINUTES = 60;
const MAX_ATTEMPTS_PER_RUN = 50;
const MPESA_FAILURE_CODES = new Set(['1', '1032', '1037', '2001']);

const buildCallbackPayload = (attempt, queryResult, callbackMetadata) => ({
  Body: {
    stkCallback: {
      MerchantRequestID: attempt.merchantRequestId,
      CheckoutRequestID: attempt.checkoutRequestId,
      ResultCode: 0,
      ResultDesc: queryResult.ResultDesc || 'Confirmed by M-Pesa status query',
      CallbackMetadata: callbackMetadata
    }
  }
});

export const runPaymentReconciliation = async () => {
  const startedAt = Date.now();
  const now = new Date();
  const queryBefore = new Date(now.getTime() - RECONCILIATION_THRESHOLD_MINUTES * 60 * 1000);
  const reviewAfter = new Date(now.getTime() - REVIEW_AFTER_MINUTES * 60 * 1000);
  let callbackSummary = { scanned: 0, processed: 0, failed: 0 };

  try {
    callbackSummary = await processPendingMpesaCallbacks({ limit: MAX_ATTEMPTS_PER_RUN });
  } catch (error) {
    console.error('M-Pesa callback inbox reconciliation failed:', error.message);
  }

  const attempts = await PaymentTransaction.find({
    provider: 'MPESA',
    isActive: true,
    status: { $in: ['INITIATING', 'PENDING', 'UNKNOWN'] },
    createdAt: { $lt: queryBefore }
  })
    .sort({ createdAt: 1 })
    .limit(MAX_ATTEMPTS_PER_RUN)
    .select('_id order checkoutRequestId merchantRequestId status expectedAmount amount phoneNumber createdAt lastQueriedAt');

  let resolved = 0;
  let failed = 0;
  let needsReview = 0;
  let skipped = 0;

  for (const attempt of attempts) {
    const ageMinutes = (Date.now() - new Date(attempt.createdAt).getTime()) / 60_000;

    if (attempt.status === 'INITIATING' || !attempt.checkoutRequestId) {
      if (ageMinutes >= 2) {
        await PaymentTransaction.updateOne(
          { _id: attempt._id, status: 'INITIATING', isActive: true },
          {
            $set: {
              status: 'RECONCILIATION_REQUIRED',
              reconciliationState: 'INITIATION_UNCERTAIN',
              reconciliationNote: 'The STK request may have been accepted but its identifiers were not recorded. Verify with Safaricom before retrying.'
            }
          }
        );
        needsReview++;
      } else {
        skipped++;
      }
      continue;
    }

    const claimedAttempt = await PaymentTransaction.findOneAndUpdate(
      {
        _id: attempt._id,
        isActive: true,
        status: { $in: ['PENDING', 'UNKNOWN'] },
        $or: [
          { lastQueriedAt: null },
          { lastQueriedAt: { $lte: queryBefore } }
        ]
      },
      { $set: { lastQueriedAt: new Date() } },
      { new: true }
    );
    if (!claimedAttempt) {
      skipped++;
      continue;
    }

    try {
      const queryResult = await queryMpesaStkStatusService(attempt.checkoutRequestId);
      const resultCode = String(queryResult?.ResultCode ?? '');
      const callbackMetadata =
        queryResult?.Body?.stkCallback?.CallbackMetadata ||
        queryResult?.CallbackMetadata;

      if (resultCode === '0') {
        if (Array.isArray(callbackMetadata?.Item)) {
          await processMpesaCallbackPayload(
            buildCallbackPayload(attempt, queryResult, callbackMetadata),
            'daraja-reconciliation-query'
          );
          resolved++;
        } else {
          const note = 'Daraja reports the request completed but did not return the receipt and amount details required for automatic settlement.';
          await PaymentTransaction.updateOne(
            { _id: attempt._id, isActive: true },
            {
              $set: {
                status: 'RECONCILIATION_REQUIRED',
                reconciliationState: 'REVIEW',
                reconciliationNote: note,
                resultCode: 0,
                resultDesc: queryResult.ResultDesc || null
              }
            }
          );
          logPaymentEvent({
            event: 'PAYMENT_REVIEW_REQUIRED',
            checkoutRequestId: attempt.checkoutRequestId,
            orderId: attempt.order,
            provider: 'MPESA',
            resultCode: 0,
            resultDesc: queryResult.ResultDesc,
            error: note
          });
          needsReview++;
        }
      } else if (MPESA_FAILURE_CODES.has(resultCode)) {
        const status = resultCode === '1032' ? 'CANCELLED' : 'FAILED';
        await PaymentTransaction.updateOne(
          { _id: attempt._id, isActive: true },
          {
            $set: {
              status,
              isActive: false,
              processedAt: new Date(),
              resultCode: Number(resultCode),
              resultDesc: queryResult.ResultDesc || null
            }
          }
        );
        if (attempt.order) {
          await Order.updateOne(
            { _id: attempt.order, paymentStatus: { $ne: 'paid' } },
            {
              $push: {
                orderEvents: {
                  status: 'PAYMENT_ATTEMPT_FAILED',
                  note: `M-Pesa attempt ${attempt._id} definitively failed during reconciliation: ${queryResult.ResultDesc || resultCode}`,
                  timestamp: new Date()
                }
              }
            }
          );
        }
        logPaymentEvent({
          event: 'PAYMENT_ATTEMPT_FAILED',
          checkoutRequestId: attempt.checkoutRequestId,
          orderId: attempt.order,
          provider: 'MPESA',
          resultCode: Number(resultCode),
          resultDesc: queryResult.ResultDesc
        });
        failed++;
      } else if (ageMinutes >= REVIEW_AFTER_MINUTES) {
        const note = `M-Pesa status remained unresolved after ${Math.floor(ageMinutes)} minutes. Verify the merchant statement before retrying or releasing the order.`;
        await PaymentTransaction.updateOne(
          { _id: attempt._id, isActive: true },
          {
            $set: {
              status: 'RECONCILIATION_REQUIRED',
              reconciliationState: 'REVIEW',
              reconciliationNote: note,
              resultCode: Number.isFinite(Number(resultCode)) ? Number(resultCode) : null,
              resultDesc: queryResult.ResultDesc || null
            }
          }
        );
        needsReview++;
      } else {
        skipped++;
      }
    } catch (error) {
      console.warn(
        `M-Pesa reconciliation query failed for attempt ${attempt._id}:`,
        error.message
      );
      if (ageMinutes >= REVIEW_AFTER_MINUTES) {
        await PaymentTransaction.updateOne(
          { _id: attempt._id, isActive: true },
          {
            $set: {
              status: 'RECONCILIATION_REQUIRED',
              reconciliationState: 'REVIEW',
              reconciliationNote: 'Daraja status could not be retrieved. Verify the merchant statement before retrying or releasing the order.'
            }
          }
        );
        needsReview++;
      } else {
        skipped++;
      }
      logPaymentEvent({
        event: 'RECONCILIATION_QUERY_FAILED',
        checkoutRequestId: attempt.checkoutRequestId,
        orderId: attempt.order,
        provider: 'MPESA',
        error: error.message
      });
    }
  }

  const result = {
    processedCallbacks: callbackSummary.processed,
    scannedCallbacks: callbackSummary.scanned,
    failedCallbacks: callbackSummary.failed,
    scanned: attempts.length,
    resolved,
    failed,
    needsReview,
    skipped,
    durationMs: Date.now() - startedAt
  };
  console.log('M-Pesa reconciliation complete:', result);
  return result;
};

export default runPaymentReconciliation;
