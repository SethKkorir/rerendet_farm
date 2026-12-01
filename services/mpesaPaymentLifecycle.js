import mongoose from 'mongoose';
import MpesaCallback from '../models/MpesaCallback.js';
import Order from '../models/Order.js';
import PaymentTransaction from '../models/PaymentTransaction.js';
import CheckoutDraft from '../models/CheckoutDraft.js';
import { emailQueue, smsQueue } from '../queues/index.js';
import { sendReceiptSms } from './smsService.js';
import { randomBytes } from 'node:crypto';
import { hashToken } from './cartService.js';
import {
  formatMpesaPhoneNumber,
  getMpesaCallbackValidationIssue,
  parseMpesaCallback
} from '../utils/mpesaUtils.js';
import { logPaymentEvent } from './paymentAuditService.js';
import { recordFunnelEvent } from '../controllers/funnelController.js';
import { redisClient } from '../config/redis.js';
import { settleStkVerifiedPayment } from './paybillLedgerService.js';
import { sendOrderConfirmationEmailHelper } from '../utils/orderEmailSender.js';
import { generateReceiptNumber } from '../utils/receiptGenerator.js';
import { broadcastOrderUpdate } from '../utils/orderEvents.js';

const TERMINAL_STATUSES = new Set(['SUCCESS', 'FAILED', 'CANCELLED']);
const CALLBACK_LOCK_TIMEOUT_MS = 2 * 60 * 1000;

export const getStkMatchWindowMs = () => (
  parseInt(process.env.STK_MATCH_WINDOW_MS, 10) || 10 * 60 * 1000
);

const notifyAdminForReview = async (message, metadata = {}) => {
  try {
    const { createAlert } = await import('../models/AdminAlert.js');
    await createAlert('warning', 'payment_review', message, metadata);
  } catch {}
};

/**
 * Pure helper to select a single candidate when an attempt is missing CheckoutRequestID.
 * Returns { matched: candidate } when exactly 1 candidate matches;
 * { matched: null, reason: 'NONE' | 'MULTIPLE', count } otherwise.
 */
export const selectSingleMissingCheckoutCandidate = (
  candidates = [],
  { normalizedPhone, amount, nowMs = Date.now(), matchWindowMs = getStkMatchWindowMs() } = {}
) => {
  const minCreatedAtMs = nowMs - matchWindowMs;
  const eligible = candidates.filter((c) => {
    if (!c) return false;
    if (c.checkoutRequestId) return false;
    if (!['INITIATING', 'RECONCILIATION_REQUIRED', 'UNKNOWN'].includes(String(c.status || ''))) {
      return false;
    }
    const createdMs = c.createdAt ? new Date(c.createdAt).getTime() : 0;
    if (createdMs < minCreatedAtMs || createdMs > nowMs + 60_000) return false;
    const expected = Number(c.expectedAmount ?? c.amount);
    if (!Number.isFinite(expected) || expected !== Number(amount)) return false;
    return String(c.phoneNumber || c.phone || '') === String(normalizedPhone || '');
  });

  if (eligible.length === 1) {
    return { matched: eligible[0], reason: 'SINGLE', count: 1 };
  }
  return {
    matched: null,
    reason: eligible.length === 0 ? 'NONE' : 'MULTIPLE',
    count: eligible.length
  };
};

const callbacksMatch = (first, second) => (
  first.checkoutRequestId === second.checkoutRequestId &&
  first.merchantRequestId === second.merchantRequestId &&
  first.resultCode === second.resultCode &&
  first.amount === second.amount &&
  String(first.receiptNumber || '') === String(second.receiptNumber || '') &&
  String(first.phoneNumber || '') === String(second.phoneNumber || '')
);

const setReviewRequired = async (attempt, callbackRecord, issue) => {
  await Promise.all([
    PaymentTransaction.updateOne(
      { _id: attempt._id, status: { $ne: 'SUCCESS' } },
      {
        $set: {
          status: 'RECONCILIATION_REQUIRED',
          reconciliationState: 'REVIEW',
          reconciliationNote: issue
        }
      }
    ),
    MpesaCallback.updateOne(
      { _id: callbackRecord._id },
      {
        $set: {
          status: 'REVIEW',
          lastError: issue,
          lastAttemptAt: new Date()
        }
      }
    )
  ]);

  logPaymentEvent({
    event: 'PAYMENT_REVIEW_REQUIRED',
    checkoutRequestId: callbackRecord.checkoutRequestId,
    provider: 'MPESA',
    orderId: attempt.order || null,
    amount: attempt.expectedAmount,
    resultCode: callbackRecord.payload?.Body?.stkCallback?.ResultCode,
    error: issue
  });

  return { status: 'RECONCILIATION_REQUIRED', message: issue };
};

const processStoredCallback = async (callbackRecord) => {
  const callback = parseMpesaCallback(callbackRecord.payload);
  let attempt = await PaymentTransaction.findOne({
    provider: 'MPESA',
    checkoutRequestId: callback.checkoutRequestId
  });

  // If no direct CheckoutRequestID match, try safe single-candidate auto-match for attempts
  // in INITIATING or RECONCILIATION_REQUIRED that have no CheckoutRequestID within STK_MATCH_WINDOW_MS
  if (!attempt && callback.resultCode === 0 && callback.phoneNumber && Number.isFinite(callback.amount)) {
    let normalizedCallbackPhone = null;
    try {
      normalizedCallbackPhone = formatMpesaPhoneNumber(String(callback.phoneNumber));
    } catch {}

    if (normalizedCallbackPhone) {
      const matchWindowMs = getStkMatchWindowMs();
      const windowCutoff = new Date(Date.now() - matchWindowMs);
      const rawCandidates = await PaymentTransaction.find({
        provider: 'MPESA',
        phoneNumber: normalizedCallbackPhone,
        expectedAmount: callback.amount,
        checkoutRequestId: null,
        status: { $in: ['INITIATING', 'RECONCILIATION_REQUIRED', 'UNKNOWN'] },
        createdAt: { $gte: windowCutoff }
      });

      const matchResult = selectSingleMissingCheckoutCandidate(rawCandidates, {
        normalizedPhone: normalizedCallbackPhone,
        amount: callback.amount,
        nowMs: Date.now(),
        matchWindowMs
      });

      if (matchResult.matched) {
        attempt = matchResult.matched;
        attempt.checkoutRequestId = callback.checkoutRequestId;
        attempt.merchantRequestId = attempt.merchantRequestId || callback.merchantRequestId;
        attempt.transactionId = callback.checkoutRequestId;
        await attempt.save();
      } else if (matchResult.reason === 'MULTIPLE') {
        const multiIssue = `Multiple (${matchResult.count}) ambiguous payment attempts matched phone and amount without a CheckoutRequestID. Manual review required.`;
        await MpesaCallback.updateOne(
          { _id: callbackRecord._id },
          { $set: { status: 'REVIEW', lastError: multiIssue, lastAttemptAt: new Date() } }
        );
        await notifyAdminForReview(multiIssue, {
          checkoutRequestId: callback.checkoutRequestId,
          amount: callback.amount
        });
        logPaymentEvent({
          event: 'PAYMENT_REVIEW_REQUIRED',
          checkoutRequestId: callback.checkoutRequestId,
          provider: 'MPESA',
          amount: callback.amount,
          resultCode: callback.resultCode,
          error: multiIssue
        });
        return { status: 'RECONCILIATION_REQUIRED', reviewRequired: true };
      }
    }
  }

  if (!attempt || !attempt.order) {
    const nextCallbackStatus = callback.resultCode === 0 ? 'REVIEW' : 'UNMATCHED';
    await MpesaCallback.updateOne(
      { _id: callbackRecord._id },
      { $set: { status: nextCallbackStatus, lastAttemptAt: new Date() } }
    );
    if (callback.resultCode === 0) {
      await notifyAdminForReview(
        `Unmatched successful M-Pesa callback (${callback.receiptNumber || callback.checkoutRequestId}) for KES ${callback.amount}.`,
        { checkoutRequestId: callback.checkoutRequestId, amount: callback.amount }
      );
    }
    logPaymentEvent({
      event: 'CALLBACK_UNMATCHED',
      checkoutRequestId: callback.checkoutRequestId,
      provider: 'MPESA',
      resultCode: callback.resultCode,
      resultDesc: callback.resultDesc,
      sourceIp: callbackRecord.sourceIp,
      error: 'Callback is durably stored but no matching payment attempt exists yet.'
    });
    return { status: nextCallbackStatus };
  }

  if (
    attempt.status === 'SUCCESS' ||
    (['FAILED', 'CANCELLED'].includes(attempt.status) && callback.resultCode !== 0)
  ) {
    await MpesaCallback.updateOne(
      { _id: callbackRecord._id },
      { $set: { status: 'PROCESSED', processedAt: new Date(), lastAttemptAt: new Date() } }
    );
    logPaymentEvent({
      event: 'IDEMPOTENCY_HIT',
      checkoutRequestId: callback.checkoutRequestId,
      provider: 'MPESA',
      orderId: attempt.order,
      metadata: { existingStatus: attempt.status }
    });
    return { status: attempt.status, duplicate: true };
  }

  const validationIssue = getMpesaCallbackValidationIssue(callback, {
    merchantRequestId: attempt.merchantRequestId,
    expectedAmount: attempt.expectedAmount ?? attempt.amount,
    phoneNumber: attempt.phoneNumber
  });

  if (validationIssue) {
    return setReviewRequired(attempt, callbackRecord, validationIssue);
  }

  const session = await mongoose.startSession();
  let outcome = { status: callback.resultCode === 0 ? 'SUCCESS' : 'FAILED' };
  let newlyPaidOrder = null;

  try {
    await session.withTransaction(async () => {
      const currentAttempt = await PaymentTransaction.findById(attempt._id).session(session);
      const order = await Order.findById(attempt.order).session(session);
      const currentCallback = await MpesaCallback.findById(callbackRecord._id).session(session);

      if (!currentAttempt || !currentCallback) {
        throw new Error('Payment attempt or callback record disappeared during settlement.');
      }

      if (
        currentAttempt.status === 'SUCCESS' ||
        (['FAILED', 'CANCELLED'].includes(currentAttempt.status) && callback.resultCode !== 0)
      ) {
        outcome = { status: currentAttempt.status, duplicate: true };
        currentCallback.status = 'PROCESSED';
        currentCallback.processedAt = new Date();
        await currentCallback.save({ session });
        return;
      }

      if (!order) {
        throw new Error('M-Pesa callback references an order that no longer exists.');
      }

      currentAttempt.resultCode = callback.resultCode;
      currentAttempt.resultDesc = callback.resultDesc;
      currentAttempt.processedAt = new Date();
      currentAttempt.rawResponse = {
        ...currentAttempt.rawResponse,
        callbackReceived: true
      };

      if (callback.resultCode !== 0) {
        currentAttempt.status = String(callback.resultCode) === '1032' ? 'CANCELLED' : 'FAILED';
        currentAttempt.isActive = false;
        currentAttempt.metadata = {
          ...(currentAttempt.metadata || {}),
          resultCode: callback.resultCode,
          resultDesc: callback.resultDesc
        };
        order.orderEvents.push({
          status: 'PAYMENT_ATTEMPT_FAILED',
          note: `M-Pesa attempt ${currentAttempt.attemptNumber} failed: ${callback.resultDesc} (Code: ${callback.resultCode})`
        });
        outcome = { status: currentAttempt.status };
      } else {
        const receiptNumber = String(callback.receiptNumber).trim().toUpperCase();
        const receiptOwner = await PaymentTransaction.findOne({
          provider: 'MPESA',
          transactionId: receiptNumber,
          _id: { $ne: currentAttempt._id }
        }).session(session);

        if (receiptOwner) {
          currentAttempt.status = 'RECONCILIATION_REQUIRED';
          currentAttempt.reconciliationState = 'REVIEW';
          currentAttempt.reconciliationNote =
            'The M-Pesa receipt number is already attached to another payment attempt. Verify the merchant statement before settling this order.';
          outcome = { status: 'RECONCILIATION_REQUIRED', reviewRequired: true };
          await currentAttempt.save({ session });
          currentCallback.status = 'REVIEW';
          currentCallback.lastError = currentAttempt.reconciliationNote;
          currentCallback.lastAttemptAt = new Date();
          await currentCallback.save({ session });
          return;
        }

        currentAttempt.status = 'SUCCESS';
        currentAttempt.isActive = false;
        currentAttempt.mpesaReceiptNumber = receiptNumber;
        currentAttempt.transactionId = receiptNumber;
        currentAttempt.idempotencyKey = callback.checkoutRequestId;

        const newerAttemptExists = await PaymentTransaction.exists({
          provider: 'MPESA',
          order: order._id,
          attemptNumber: { $gt: currentAttempt.attemptNumber || 1 }
        }).session(session);

        const orderWasAmended = Number(order.total) !== Number(currentAttempt.expectedAmount ?? currentAttempt.amount);

        if (order.paymentStatus === 'paid' || newerAttemptExists) {
          currentAttempt.reconciliationState = 'DUPLICATE_PAYMENT';
          currentAttempt.reconciliationNote = order.paymentStatus === 'paid'
            ? 'M-Pesa reported a successful payment after the order was already paid (duplicate_payment). Verify and arrange any required refund.'
            : 'M-Pesa reported a late successful payment on an older superseded attempt (duplicate_payment). Verify before settling or refunding.';
          outcome = { status: 'RECONCILIATION_REQUIRED', reviewRequired: true, reason: 'duplicate_payment' };
        } else if (order.paymentStatus === 'expired' || order.orderStatus === 'cancelled' || order.status === 'cancelled') {
          currentAttempt.reconciliationState = 'PAID_AFTER_CANCEL';
          currentAttempt.reconciliationNote =
            'M-Pesa reported a successful payment for an expired or cancelled order (paid_after_cancel). Review fulfillment or refund before proceeding.';
          outcome = { status: 'RECONCILIATION_REQUIRED', reviewRequired: true, reason: 'paid_after_cancel' };
        } else if (orderWasAmended) {
          currentAttempt.reconciliationState = 'AMOUNT_MISMATCH';
          currentAttempt.reconciliationNote =
            `Order total was amended (Order: KES ${order.total}, Paid: KES ${callback.amount}). Review before settling.`;
          outcome = { status: 'RECONCILIATION_REQUIRED', reviewRequired: true, reason: 'amended_order' };
        } else if (order.paymentStatus !== 'pending' && order.paymentStatus !== 'failed') {
          currentAttempt.reconciliationState = 'REVIEW';
          currentAttempt.status = 'RECONCILIATION_REQUIRED';
          currentAttempt.isActive = true;
          currentAttempt.reconciliationNote =
            `Order payment status "${order.paymentStatus}" is not eligible for automatic M-Pesa settlement.`;
          outcome = { status: 'RECONCILIATION_REQUIRED', reviewRequired: true };
        } else {
          const officialReceiptNo =
            order.receipt?.receiptNumber && /^#?REC-/i.test(String(order.receipt.receiptNumber))
              ? String(order.receipt.receiptNumber).replace(/^#/, '').toUpperCase()
              : generateReceiptNumber(order.orderNumber);

          order.paymentStatus = 'paid';
          order.status = 'paid';
          order.transactionId = currentAttempt.mpesaReceiptNumber;
          order.paymentConfirmation = {
            mpesaCode: currentAttempt.mpesaReceiptNumber,
            amountReceived: callback.amount,
            confirmedAt: new Date()
          };
          order.paymentConfirmations.push({
            mpesaCode: currentAttempt.mpesaReceiptNumber,
            amountReceived: callback.amount,
            confirmedAt: new Date(),
            receiptNumber: officialReceiptNo,
            notes: 'Verified via M-Pesa STK Push'
          });
          order.receipt = {
            receiptNumber: officialReceiptNo,
            issueDate: new Date(),
            paymentType: 'full',
            amountReceived: callback.amount,
            outstandingBalance: 0,
            generatedAt: new Date()
          };
          order.totalPaid = (order.totalPaid || 0) + callback.amount;
          order.outstandingBalance = Math.max(0, order.total - order.totalPaid);
          order.orderEvents.push({
            status: 'PAYMENT_CONFIRMED',
            note: `M-Pesa STK payment confirmed (Ref: ${currentAttempt.mpesaReceiptNumber}, Receipt: ${officialReceiptNo}). Amount: KES ${callback.amount}`,
            user: null
          });
          await order.save({ session });
          newlyPaidOrder = order;

          // Settle into unified financial ledger
          try {
            await settleStkVerifiedPayment({
              order,
              attempt: currentAttempt,
              receiptNumber: currentAttempt.mpesaReceiptNumber,
              amount: callback.amount,
              notes: 'STK push webhook settlement'
            });
          } catch (ledgerErr) {
            console.error('Failed to settle STK into unified ledger:', ledgerErr.message);
          }
        }

        currentAttempt.amount = callback.amount;
        currentAttempt.mpesaReceipt = receiptNumber;
        currentAttempt.rawCallback = callbackRecord.payload;
        currentAttempt.metadata = {
          ...(currentAttempt.metadata || {}),
          resultCode: callback.resultCode,
          resultDesc: callback.resultDesc,
          transactionDate: callback.transactionDate || null
        };
      }

      await currentAttempt.save({ session });
      currentCallback.status = outcome.reviewRequired ? 'REVIEW' : 'PROCESSED';
      currentCallback.lastError = outcome.reviewRequired
        ? currentAttempt.reconciliationNote
        : null;
      currentCallback.lastAttemptAt = new Date();
      if (!outcome.reviewRequired) currentCallback.processedAt = new Date();
      await currentCallback.save({ session });
    });
  } finally {
    session.endSession();
  }

  // Release order payment lock & cross-order phone guard on terminal callback
  if (attempt.order && redisClient && redisClient.status === 'ready') {
    try { await redisClient.del(`pay:${attempt.order}`); } catch {}
  }
  if (attempt.phoneNumber && redisClient && redisClient.status === 'ready') {
    try { await redisClient.del(`stk:active:${attempt.phoneNumber}`); } catch {}
  }

  if (outcome.reviewRequired) {
    await notifyAdminForReview(
      `M-Pesa payment requires review for Order #${newlyPaidOrder?.orderNumber || attempt.order}: ${attempt.reconciliationNote || outcome.reason || 'Review required'}`,
      { checkoutRequestId: callback.checkoutRequestId, orderId: attempt.order }
    );
  }

  // Record server-side funnel event if sessionId was captured on the attempt
  const attemptSessionId = attempt.metadata?.sessionId;
  if (attemptSessionId) {
    recordFunnelEvent({
      sessionId: attemptSessionId,
      event: callback.resultCode === 0 ? 'payment_succeeded' : 'payment_failed'
    }).catch(() => {});
  }

  if (newlyPaidOrder) {
    broadcastOrderUpdate(newlyPaidOrder);
    // Delete CheckoutDraft when the order is paid
    try {
      const draftPredicates = [];
      if (newlyPaidOrder.guestTokenHash) {
        draftPredicates.push({ guestTokenHash: newlyPaidOrder.guestTokenHash });
      }
      const paidPhone = newlyPaidOrder.contact?.phone || newlyPaidOrder.shippingAddress?.phone;
      if (paidPhone) {
        draftPredicates.push({ phone: paidPhone });
      }
      if (draftPredicates.length > 0) {
        await CheckoutDraft.deleteMany({ $or: draftPredicates });
      }
    } catch (draftErr) {
      console.warn('Could not delete CheckoutDraft after payment:', draftErr.message);
    }

    // Dispatch receipt SMS (and enqueue job) with order number, total, and tracking link
    try {
      const recipientPhone = newlyPaidOrder.contact?.phone || newlyPaidOrder.shippingAddress?.phone || callback.phoneNumber;
      if (recipientPhone) {
        let trackingUrl = `/track-order/${newlyPaidOrder.orderNumber}`;
        if (!newlyPaidOrder.accessTokenHash) {
          const freshToken = randomBytes(24).toString('base64url');
          await Order.updateOne(
            { _id: newlyPaidOrder._id },
            { $set: { accessTokenHash: hashToken(freshToken) } }
          );
          trackingUrl = `/track-order/${newlyPaidOrder.orderNumber}?token=${encodeURIComponent(freshToken)}`;
        }
        if (smsQueue) {
          await smsQueue.add(
            'orderReceiptSms',
            {
              to: recipientPhone,
              orderNumber: newlyPaidOrder.orderNumber,
              total: newlyPaidOrder.total,
              trackingUrl
            },
            { jobId: `mpesa-receipt-sms-${newlyPaidOrder._id}` }
          );
        }
        await sendReceiptSms({
          to: recipientPhone,
          orderNumber: newlyPaidOrder.orderNumber,
          total: newlyPaidOrder.total,
          trackingUrl
        });
      }
    } catch (smsErr) {
      console.warn('Receipt SMS dispatch warning:', smsErr.message);
    }

    const customerEmail = newlyPaidOrder.contact?.email || newlyPaidOrder.shippingAddress?.email || newlyPaidOrder.user?.email || null;
    if (customerEmail) {
      let enqueued = false;
      const isRealWorkerReady = Boolean(
        redisClient &&
        redisClient.status === 'ready' &&
        !process.env.VERCEL &&
        emailQueue &&
        typeof emailQueue.add === 'function'
      );

      if (isRealWorkerReady) {
        try {
          await emailQueue.add(
            'orderConfirmation',
            {
              orderId: newlyPaidOrder._id.toString(),
              orderNumber: newlyPaidOrder.orderNumber,
              email: customerEmail
            },
            { jobId: `mpesa-order-confirmation-${newlyPaidOrder._id}` }
          );
          enqueued = true;
          logPaymentEvent({
            event: 'EMAIL_DISPATCHED',
            checkoutRequestId: callback.checkoutRequestId,
            orderId: newlyPaidOrder._id,
            orderNumber: newlyPaidOrder.orderNumber,
            provider: 'MPESA',
            metadata: { queue: 'emailQueue', jobName: 'orderConfirmation' }
          });
        } catch (queueError) {
          console.error('M-Pesa confirmation email enqueue failed:', queueError.message);
        }
      }

      // Deliver directly with PDF receipt attached when Redis worker is offline or in serverless environment
      if (!enqueued) {
        await sendOrderConfirmationEmailHelper(newlyPaidOrder, { direct: true }).catch(err => {
          console.warn('Direct STK confirmation email with receipt failed:', err.message);
        });
      }
    }
  }

  logPaymentEvent({
    event: outcome.reviewRequired
      ? 'PAYMENT_REVIEW_REQUIRED'
      : callback.resultCode === 0
        ? 'ORDER_PAID'
        : 'ORDER_FAILED',
    checkoutRequestId: callback.checkoutRequestId,
    mpesaReceiptNumber: callback.resultCode === 0 ? callback.receiptNumber : null,
    orderId: attempt.order,
    orderNumber: newlyPaidOrder?.orderNumber || null,
    amount: callback.amount || null,
    provider: 'MPESA',
    resultCode: callback.resultCode,
    resultDesc: callback.resultDesc,
    sourceIp: callbackRecord.sourceIp,
    error: outcome.reviewRequired ? attempt.reconciliationNote : null
  });

  return outcome;
};

export const processMpesaCallbackPayload = async (body, sourceIp = 'unknown') => {
  const callback = parseMpesaCallback(body);
  const now = new Date();
  const callbackRecord = await MpesaCallback.findOneAndUpdate(
    { checkoutRequestId: callback.checkoutRequestId },
    {
      $setOnInsert: {
        checkoutRequestId: callback.checkoutRequestId,
        merchantRequestId: callback.merchantRequestId,
        payload: body,
        status: 'RECEIVED'
      },
      $set: {
        sourceIp,
        lastReceivedAt: now
      },
      $inc: { deliveryCount: 1 }
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );

  const storedCallback = parseMpesaCallback(callbackRecord.payload);
  if (!callbacksMatch(storedCallback, callback)) {
    // If the previously stored record was synthesized by daraja-status-query (using CheckoutRequestID as placeholder receipt)
    // and the real Safaricom callback just arrived with the real MpesaReceiptNumber for the same successful payment,
    // upgrade the receipt cleanly instead of flagging a false conflict.
    const isSyntheticReceiptUpgrade =
      callbackRecord.sourceIp === 'daraja-status-query' &&
      sourceIp !== 'daraja-status-query' &&
      storedCallback.resultCode === 0 &&
      callback.resultCode === 0 &&
      Math.round(Number(storedCallback.amount)) === Math.round(Number(callback.amount)) &&
      String(storedCallback.receiptNumber || '') === String(storedCallback.checkoutRequestId) &&
      typeof callback.receiptNumber === 'string' &&
      callback.receiptNumber.trim() &&
      callback.receiptNumber.trim() !== callback.checkoutRequestId;

    if (isSyntheticReceiptUpgrade) {
      const realReceipt = String(callback.receiptNumber).trim().toUpperCase();
      await Promise.all([
        MpesaCallback.updateOne(
          { _id: callbackRecord._id },
          { $set: { payload: body, sourceIp, status: 'PROCESSED', processedAt: now, lastAttemptAt: now, lastError: null } }
        ),
        PaymentTransaction.updateOne(
          { provider: 'MPESA', checkoutRequestId: callback.checkoutRequestId, status: 'SUCCESS' },
          { $set: { mpesaReceiptNumber: realReceipt, mpesaReceipt: realReceipt, transactionId: realReceipt, rawCallback: body } }
        ),
        Order.updateOne(
          { transactionId: callback.checkoutRequestId },
          {
            $set: {
              transactionId: realReceipt,
              'paymentConfirmation.mpesaCode': realReceipt
            }
          }
        )
      ]);
      return { ResultCode: 0, ResultDesc: 'Receipt updated from Safaricom callback.' };
    }

    const issue = 'Conflicting M-Pesa callbacks were received for the same CheckoutRequestID.';
    await Promise.all([
      MpesaCallback.updateOne(
        { _id: callbackRecord._id },
        {
          $set: { status: 'REVIEW', lastError: issue, lastAttemptAt: now },
          $push: {
            conflictingPayloads: {
              $each: [body],
              $slice: -10
            }
          }
        }
      ),
      PaymentTransaction.updateOne(
        {
          provider: 'MPESA',
          checkoutRequestId: callback.checkoutRequestId,
          status: { $ne: 'SUCCESS' }
        },
        {
          $set: {
            status: 'RECONCILIATION_REQUIRED',
            reconciliationState: 'REVIEW',
            reconciliationNote: issue
          }
        }
      )
    ]);
    logPaymentEvent({
      event: 'PAYMENT_REVIEW_REQUIRED',
      checkoutRequestId: callback.checkoutRequestId,
      provider: 'MPESA',
      resultCode: callback.resultCode,
      resultDesc: callback.resultDesc,
      sourceIp,
      error: issue
    });
    return { ResultCode: 0, ResultDesc: 'Conflicting callback saved for reconciliation.' };
  }

  logPaymentEvent({
    event: 'CALLBACK_RECEIVED',
    checkoutRequestId: callback.checkoutRequestId,
    provider: 'MPESA',
    resultCode: callback.resultCode,
    resultDesc: callback.resultDesc,
    sourceIp,
    metadata: {
      merchantRequestId: callback.merchantRequestId,
      deliveryCount: callbackRecord.deliveryCount
    }
  });

  const lockCutoff = new Date(Date.now() - CALLBACK_LOCK_TIMEOUT_MS);
  const claimed = await MpesaCallback.findOneAndUpdate(
    {
      _id: callbackRecord._id,
      $or: [
        { status: { $in: ['RECEIVED', 'UNMATCHED'] } },
        { status: 'PROCESSING', lastAttemptAt: { $lt: lockCutoff } }
      ]
    },
    { $set: { status: 'PROCESSING', lastAttemptAt: now, lastError: null } },
    { new: true }
  );

  if (!claimed) {
    return { ResultCode: 0, ResultDesc: 'Callback already being processed or reviewed.' };
  }

  try {
    const result = await processStoredCallback(claimed);
    return {
      ResultCode: 0,
      ResultDesc: result.status === 'UNMATCHED'
        ? 'Callback stored for payment reconciliation.'
        : 'Callback received and processed.'
    };
  } catch (error) {
    await MpesaCallback.updateOne(
      { _id: claimed._id },
      { $set: { status: 'RECEIVED', lastError: error.message, lastAttemptAt: new Date() } }
    );
    throw error;
  }
};

export const processMpesaCallbackByCheckoutId = async (checkoutRequestId) => {
  const callbackRecord = await MpesaCallback.findOne({ checkoutRequestId });
  if (!callbackRecord || callbackRecord.status === 'PROCESSED' || callbackRecord.status === 'REVIEW') {
    return null;
  }

  const staleProcessingBefore = new Date(Date.now() - CALLBACK_LOCK_TIMEOUT_MS);
  const claimed = await MpesaCallback.findOneAndUpdate(
    {
      _id: callbackRecord._id,
      $or: [
        { status: { $in: ['RECEIVED', 'UNMATCHED'] } },
        { status: 'PROCESSING', lastAttemptAt: { $lt: staleProcessingBefore } }
      ]
    },
    { $set: { status: 'PROCESSING', lastAttemptAt: new Date(), lastError: null } },
    { new: true }
  );
  if (!claimed) return null;

  try {
    return await processStoredCallback(claimed);
  } catch (error) {
    await MpesaCallback.updateOne(
      { _id: claimed._id },
      { $set: { status: 'RECEIVED', lastError: error.message, lastAttemptAt: new Date() } }
    );
    throw error;
  }
};

export const processPendingMpesaCallbacks = async ({ limit = 50 } = {}) => {
  const staleProcessingBefore = new Date(Date.now() - CALLBACK_LOCK_TIMEOUT_MS);
  const staleUnmatchedBefore = new Date(Date.now() - 5 * 60 * 1000);
  const callbacks = await MpesaCallback.find({
    $or: [
      { status: 'RECEIVED' },
      { status: 'PROCESSING', lastAttemptAt: { $lt: staleProcessingBefore } },
      { status: 'UNMATCHED', updatedAt: { $lt: staleUnmatchedBefore } }
    ]
  })
    .sort({ updatedAt: 1 })
    .limit(limit)
    .select('_id checkoutRequestId');

  const result = { scanned: callbacks.length, processed: 0, failed: 0 };
  for (const callback of callbacks) {
    try {
      const outcome = await processMpesaCallbackByCheckoutId(callback.checkoutRequestId);
      if (outcome) result.processed++;
    } catch (error) {
      result.failed++;
      console.error(
        `M-Pesa callback reconciliation failed for ${callback.checkoutRequestId}:`,
        error.message
      );
    }
  }

  return result;
};

export default {
  processMpesaCallbackPayload,
  processMpesaCallbackByCheckoutId,
  processPendingMpesaCallbacks
};
