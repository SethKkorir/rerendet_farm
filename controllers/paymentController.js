import asyncHandler from 'express-async-handler';
import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import Order from '../models/Order.js';
import PaymentTransaction from '../models/PaymentTransaction.js';
import VerifiedPayment from '../models/VerifiedPayment.js';
import {
  getMpesaConfiguration,
  getMpesaBusinessDisplayName,
  initiateMpesaStkPushService,
  queryMpesaStkStatusService
} from '../services/mpesaService.js';
import { createPayPalOrderService, capturePayPalOrderService } from '../services/paypalService.js';
import { convertKEStoUSD } from '../utils/currencyConverter.js';
import { sendOrderConfirmationEmailHelper } from '../utils/orderEmailSender.js';
import { recordPaymentFailure } from '../utils/securityAlerts.js';
import { formatMpesaPhoneNumber, normalizeMpesaTransactionCode } from '../utils/mpesaUtils.js';
import { processMpesaCallbackByCheckoutId, processMpesaCallbackPayload } from '../services/mpesaPaymentLifecycle.js';
import { stkReconcileQueue } from '../queues/index.js';
import { redisClient } from '../config/redis.js';
import { canAccessOrder, ORDER_NOT_FOUND_RESPONSE } from '../services/orderAccessService.js';
import { recordFunnelEvent } from './funnelController.js';
import { logPaymentEvent } from '../services/paymentAuditService.js';
import { calculateOrderOutstandingBalance } from '../services/paybillLedgerService.js';

const ACTIVE_MPESA_STATUSES = ['INITIATING', 'PENDING', 'PROCESSING', 'UNKNOWN', 'RECONCILIATION_REQUIRED'];
const MAX_MPESA_ATTEMPTS_PER_ORDER = 3;
const MAX_STK_PUSHES_PER_PHONE_PER_HOUR = parseInt(process.env.MAX_STK_PUSHES_PER_PHONE_PER_HOUR, 10) || 5;
const MPESA_DEFINITIVE_FAILURE_CODES = new Set(['1', '17', '26', '1001', '1019', '1025', '1032', '1036', '1037', '2001', '2006', '9999']);
const MPESA_STILL_PROCESSING_CODES = new Set(['', '4999']);

const getMpesaFailureDescription = (resultCode, fallbackDesc = '') => {
  const code = String(resultCode ?? '');
  if (code === '1032') return 'You cancelled the M-Pesa prompt on your phone. You can try again below.';
  if (code === '1037') return 'M-Pesa prompt timed out — please ensure your phone is unlocked and try again.';
  if (code === '2001') return 'Wrong M-Pesa PIN entered. Please try again.';
  if (code === '1' || code === '2006') return 'Insufficient M-Pesa balance. Top up and try again.';
  if (code === '1019') return 'M-Pesa prompt expired before completion. Please try again.';
  if (code === '1001') return 'Another M-Pesa prompt was active on your phone. Please try again.';
  return fallbackDesc || 'M-Pesa payment was not completed. You can try again below.';
};

export const getStkPromptTtlSeconds = () => (
  parseInt(process.env.STK_PROMPT_TTL_SECONDS, 10) || 90
);

export const getStkRetrySafeWindowMs = () => (
  parseInt(process.env.STK_RETRY_SAFE_WINDOW_MS, 10) || 5 * 60 * 1000
);

export const getStkUnconfirmedTimeoutMs = () => (
  parseInt(process.env.STK_UNCONFIRMED_TIMEOUT_MS, 10) || 10 * 60 * 1000
);

const inMemoryPayLocks = new Map();
const inMemoryPhoneGuards = new Map();

export const acquireOrderPayLock = async (orderId, ttlSeconds = 60) => {
  const key = `pay:${orderId}`;
  if (redisClient && redisClient.status === 'ready') {
    const res = await redisClient.set(key, '1', 'NX', 'EX', ttlSeconds);
    return res === 'OK';
  }
  const existingExpiry = inMemoryPayLocks.get(key);
  if (existingExpiry && existingExpiry > Date.now()) {
    return false;
  }
  inMemoryPayLocks.set(key, Date.now() + ttlSeconds * 1000);
  return true;
};

export const releaseOrderPayLock = async (orderId) => {
  const key = `pay:${orderId}`;
  if (redisClient && redisClient.status === 'ready') {
    try { await redisClient.del(key); } catch {}
  }
  inMemoryPayLocks.delete(key);
};

/**
 * Cross-order phone guard: Redis key stk:active:{phone} with atomic SET NX EX.
 * Returns { acquired: true } or { acquired: false, holderOrderId, retryAfterSeconds }.
 */
export const acquirePhonePromptGuard = async (phone, orderId, ttlSeconds = getStkPromptTtlSeconds()) => {
  const key = `stk:active:${phone}`;
  const orderIdStr = String(orderId);

  if (redisClient && redisClient.status === 'ready') {
    const setRes = await redisClient.set(key, orderIdStr, 'NX', 'EX', ttlSeconds);
    if (setRes === 'OK') {
      return { acquired: true, retryAfterSeconds: 0 };
    }
    const [holder, ttl] = await Promise.all([
      redisClient.get(key),
      redisClient.ttl(key)
    ]);
    if (holder === orderIdStr) {
      return { acquired: true, retryAfterSeconds: 0 };
    }
    return {
      acquired: false,
      holderOrderId: holder,
      retryAfterSeconds: ttl && ttl > 0 ? ttl : ttlSeconds
    };
  }

  const now = Date.now();
  const existing = inMemoryPhoneGuards.get(key);
  if (existing && existing.expiresAt > now) {
    if (existing.orderId === orderIdStr) {
      return { acquired: true, retryAfterSeconds: 0 };
    }
    const remainingSec = Math.max(1, Math.ceil((existing.expiresAt - now) / 1000));
    return {
      acquired: false,
      holderOrderId: existing.orderId,
      retryAfterSeconds: remainingSec
    };
  }

  inMemoryPhoneGuards.set(key, {
    orderId: orderIdStr,
    expiresAt: now + ttlSeconds * 1000
  });
  return { acquired: true, retryAfterSeconds: 0 };
};

export const releasePhonePromptGuard = async (phone, orderId = null) => {
  if (!phone) return;
  const key = `stk:active:${phone}`;
  if (redisClient && redisClient.status === 'ready') {
    try {
      if (orderId) {
        const current = await redisClient.get(key);
        if (current && current !== String(orderId)) return;
      }
      await redisClient.del(key);
    } catch {}
  }
  const existing = inMemoryPhoneGuards.get(key);
  if (existing && (!orderId || existing.orderId === String(orderId))) {
    inMemoryPhoneGuards.delete(key);
  }
};

/**
 * Evaluates an attempt's retry eligibility and unknown/review state based on
 * STK_RETRY_SAFE_WINDOW_MS (default 5m) and STK_UNCONFIRMED_TIMEOUT_MS (default 10m).
 */
export const evaluateAttemptRetryState = (attempt, nowMs = Date.now(), {
  safeWindowMs = getStkRetrySafeWindowMs(),
  unconfirmedTimeoutMs = getStkUnconfirmedTimeoutMs()
} = {}) => {
  if (!attempt) {
    return {
      uiState: 'idle',
      canRetry: true,
      retryAfterSeconds: 0,
      isUnknownOutcome: false,
      isReviewRequired: false,
      exceededUnconfirmedTimeout: false,
      warningMessage: null
    };
  }

  const status = String(attempt.status || '').toUpperCase();
  const createdAtMs = attempt.createdAt ? new Date(attempt.createdAt).getTime() : nowMs;
  const ageMs = Math.max(0, nowMs - createdAtMs);

  if (status === 'SUCCESS') {
    return {
      uiState: 'succeeded',
      canRetry: false,
      retryAfterSeconds: 0,
      isUnknownOutcome: false,
      isReviewRequired: false,
      exceededUnconfirmedTimeout: false,
      warningMessage: null
    };
  }

  if (status === 'FAILED' || status === 'CANCELLED') {
    return {
      uiState: 'failed',
      canRetry: true,
      retryAfterSeconds: 0,
      isUnknownOutcome: false,
      isReviewRequired: false,
      exceededUnconfirmedTimeout: false,
      warningMessage: null
    };
  }

  const isExplicitReview =
    attempt.reconciliationState === 'REVIEW' ||
    attempt.reconciliationState === 'DUPLICATE_PAYMENT' ||
    attempt.reconciliationState === 'PAID_AFTER_CANCEL' ||
    Boolean(attempt.manualClaim?.submitted);

  const exceededUnconfirmedTimeout = ageMs >= unconfirmedTimeoutMs;

  if (isExplicitReview || exceededUnconfirmedTimeout) {
    return {
      uiState: 'review',
      canRetry: false,
      retryAfterSeconds: 0,
      isUnknownOutcome: false,
      isReviewRequired: true,
      exceededUnconfirmedTimeout,
      warningMessage: "If you received an M-Pesa confirmation SMS, don't pay again."
    };
  }

  const isUnknown =
    status === 'UNKNOWN' ||
    status === 'RECONCILIATION_REQUIRED' ||
    attempt.reconciliationState === 'INITIATION_UNCERTAIN' ||
    ((status === 'PENDING' || status === 'INITIATING') && ageMs >= 90_000);

  if (isUnknown) {
    const canRetry = ageMs >= safeWindowMs;
    const retryAfterSeconds = canRetry
      ? 0
      : Math.max(1, Math.ceil((safeWindowMs - ageMs) / 1000));
    return {
      uiState: 'unknown',
      canRetry,
      retryAfterSeconds,
      isUnknownOutcome: true,
      isReviewRequired: false,
      exceededUnconfirmedTimeout: false,
      warningMessage: canRetry
        ? "If you received an M-Pesa confirmation SMS, don't pay again."
        : null
    };
  }

  return {
    uiState: 'waiting',
    canRetry: false,
    retryAfterSeconds: Math.max(1, Math.ceil((safeWindowMs - ageMs) / 1000)),
    isUnknownOutcome: false,
    isReviewRequired: false,
    exceededUnconfirmedTimeout: false,
    warningMessage: null
  };
};

const isPaymentAdmin = (user) => (
  user?.isAdmin === true || ['admin', 'super-admin'].includes(user?.role)
);

const sendMpesaAttemptResponse = (res, attempt, order, {
  statusCode = 200,
  success = true,
  message = 'M-Pesa payment status retrieved.',
  extra = {}
} = {}) => {
  const retryEval = evaluateAttemptRetryState(attempt);
  const businessDisplayName = getMpesaBusinessDisplayName();
  const data = {
    paymentId: attempt?._id,
    status: attempt?.status,
    uiState: retryEval.uiState,
    canRetry: retryEval.canRetry,
    retryAfterSeconds: extra.retryAfterSeconds ?? retryEval.retryAfterSeconds,
    isUnknownOutcome: retryEval.isUnknownOutcome,
    isReviewRequired: retryEval.isReviewRequired,
    warningMessage: retryEval.warningMessage,
    businessDisplayName,
    checkoutRequestId: attempt?.checkoutRequestId || undefined,
    orderId: order?._id || attempt?.order,
    orderNumber: order?.orderNumber,
    amount: attempt?.expectedAmount ?? attempt?.amount ?? order?.total,
    receiptNumber: attempt?.mpesaReceiptNumber || undefined,
    resultCode: attempt?.resultCode ?? undefined,
    reconciliationNote: (attempt?.reconciliationNote && !attempt.reconciliationNote.includes('callback') && !attempt.reconciliationNote.includes('CheckoutRequestID'))
      ? attempt.reconciliationNote
      : undefined,
    paymentStatus: order?.paymentStatus,
    orderStatus: order?.status || (order?.paymentStatus === 'paid' ? 'paid' : 'pending_payment'),
    ...extra
  };
  return res.status(statusCode).json({ success, message, ...data, data });
};

const canAccessMpesaAttempt = (attempt, order, reqOrUser) => {
  const user = reqOrUser?.user !== undefined ? reqOrUser.user : reqOrUser;
  if (
    isPaymentAdmin(user) ||
    (order?.user && user?._id && String(order.user) === String(user._id)) ||
    (attempt?.user && user?._id && String(attempt.user) === String(user._id))
  ) {
    return true;
  }
  if (reqOrUser && (reqOrUser.cookies || reqOrUser.guest || reqOrUser.query || reqOrUser.headers)) {
    return canAccessOrder(order, reqOrUser);
  }
  return false;
};

// @desc    Initiate M-Pesa Express (STK Push)
// @route   POST /api/payments/mpesa/stk | POST /api/orders/:id/pay
// @access  Public (optionalAuth + orderAccessService)
export const processMpesaPayment = asyncHandler(async (req, res) => {
  const orderId = req.params?.id || req.body?.orderId;
  const rawPhone = req.body?.phoneNumber || req.body?.phone || null;
  const sessionId = req.body?.sessionId || req.get('X-Funnel-Session') || null;
  const requestIdempotencyKey = String(
    req.get('Idempotency-Key') || req.body?.idempotencyKey || randomUUID()
  ).trim();

  if (!orderId) {
    return res.status(400).json({
      success: false,
      message: 'Order ID is required.'
    });
  }
  if (requestIdempotencyKey.length < 16 || requestIdempotencyKey.length > 128) {
    return res.status(400).json({
      success: false,
      message: 'The payment request key is invalid. Please try again.'
    });
  }

  let order = null;
  if (mongoose.Types.ObjectId.isValid(orderId)) {
    order = await Order.findById(orderId);
  }
  if (!order) {
    order = await Order.findOne({ orderNumber: String(orderId).trim() });
  }
  if (!order || !canAccessOrder(order, req)) {
    return res.status(404).json(ORDER_NOT_FOUND_RESPONSE);
  }

  const effectivePhone = rawPhone || order.contact?.phone || order.shippingAddress?.phone;
  if (!effectivePhone) {
    return res.status(400).json({
      success: false,
      message: 'M-Pesa phone number is required.'
    });
  }

  let formattedPhone;
  try {
    formattedPhone = formatMpesaPhoneNumber(String(effectivePhone));
  } catch (error) {
    return res.status(400).json({ success: false, message: error.message });
  }

  if (order.paymentStatus === 'paid') {
    const recordedAttempt = await PaymentTransaction.findOne({
      provider: 'MPESA',
      requestIdempotencyKey
    });
    if (recordedAttempt && String(recordedAttempt.order) === String(order._id)) {
      if (recordedAttempt.phoneNumber !== formattedPhone) {
        return res.status(409).json({
          success: false,
          message: 'This payment request key has already been used with different payment details.'
        });
      }
      return sendMpesaAttemptResponse(res, recordedAttempt, order, {
        message: 'This payment request has already been recorded.'
      });
    }
    return res.status(400).json({ success: false, message: 'Order is already paid' });
  }
  if (!/^(mpesa(?:[-_ ]?stk|[-_ ]?express)?|paybill)$/i.test(String(order.paymentMethod || ''))) {
    return res.status(400).json({ success: false, message: 'This order is not configured for M-Pesa STK payment.' });
  }
  if (order.paymentStatus !== 'pending' && order.paymentStatus !== 'failed') {
    return res.status(409).json({
      success: false,
      message: `This order cannot accept an STK payment while its payment status is ${order.paymentStatus}.`
    });
  }
  if (order.orderStatus === 'cancelled' || order.stockReleased) {
    return res.status(409).json({ success: false, message: 'This order is no longer available for payment.' });
  }
  if (order.paymentExpiresAt && order.paymentExpiresAt <= new Date()) {
    return res.status(410).json({ success: false, message: 'The payment window for this order has expired.' });
  }

  const existingByKey = await PaymentTransaction.findOne({
    provider: 'MPESA',
    requestIdempotencyKey
  });
  if (existingByKey) {
    const existingOrder = existingByKey.order
      ? await Order.findById(existingByKey.order)
      : order;
    if (!canAccessMpesaAttempt(existingByKey, existingOrder, req)) {
      return res.status(404).json(ORDER_NOT_FOUND_RESPONSE);
    }
    if (
      String(existingByKey.order) !== String(order._id) ||
      existingByKey.phoneNumber !== formattedPhone
    ) {
      return res.status(409).json({
        success: false,
        message: 'This payment request key has already been used with different payment details.'
      });
    }
    return sendMpesaAttemptResponse(res, existingByKey, existingOrder, {
      statusCode: existingByKey.status === 'RECONCILIATION_REQUIRED' ? 202 : 200,
      message: existingByKey.status === 'RECONCILIATION_REQUIRED'
        ? 'Payment status needs verification. Do not start another payment yet.'
        : 'This payment request has already been recorded.'
    });
  }

  // Redis / in-memory lock: SET pay:{orderId} NX EX 60 so double taps cannot send two pushes
  const lockAcquired = await acquireOrderPayLock(String(order._id), 60);
  if (!lockAcquired) {
    const inFlightAttempt = await PaymentTransaction.findOne({
      provider: 'MPESA',
      order: order._id
    }).sort({ createdAt: -1 });
    if (inFlightAttempt) {
      return sendMpesaAttemptResponse(res, inFlightAttempt, order, {
        statusCode: 200,
        message: 'An M-Pesa payment prompt is already in progress for this order.'
      });
    }
    return res.status(409).json({
      success: false,
      code: 'PAYMENT_LOCKED',
      message: 'A payment request is already in progress for this order. Please check your phone.'
    });
  }

  const activeAttempt = await PaymentTransaction.findOne({
    provider: 'MPESA',
    order: order._id,
    isActive: true
  }).sort({ createdAt: -1 });
  if (activeAttempt) {
    const activeEval = evaluateAttemptRetryState(activeAttempt);
    if (!activeEval.canRetry) {
      await releaseOrderPayLock(String(order._id));
      return sendMpesaAttemptResponse(res, activeAttempt, order, {
        statusCode: activeAttempt.status === 'RECONCILIATION_REQUIRED' ? 202 : 200,
        message: activeAttempt.status === 'RECONCILIATION_REQUIRED'
          ? 'The previous payment outcome is still being verified. Do not start another payment yet.'
          : 'An M-Pesa payment request is already in progress for this order.'
      });
    }
    // Safe retry window has elapsed for an unknown attempt; mark previous attempt inactive before starting fresh
    activeAttempt.isActive = false;
    await activeAttempt.save();
  }

  const reviewAttempt = await PaymentTransaction.findOne({
    provider: 'MPESA',
    order: order._id,
    status: 'RECONCILIATION_REQUIRED'
  }).sort({ createdAt: -1 });
  if (reviewAttempt) {
    const reviewEval = evaluateAttemptRetryState(reviewAttempt);
    if (!reviewEval.canRetry) {
      await releaseOrderPayLock(String(order._id));
      return sendMpesaAttemptResponse(res, reviewAttempt, order, {
        statusCode: 202,
        message: 'A previous M-Pesa payment still needs verification. Do not start another payment yet.'
      });
    }
  }

  // Count only accepted pushes (or attempts where countsTowardLimits !== false)
  const previousAttemptCount = await PaymentTransaction.countDocuments({
    provider: 'MPESA',
    order: order._id,
    countsTowardLimits: { $ne: false }
  });
  if (previousAttemptCount >= MAX_MPESA_ATTEMPTS_PER_ORDER) {
    await releaseOrderPayLock(String(order._id));
    return res.status(429).json({
      success: false,
      message: 'The maximum number of M-Pesa attempts for this order has been reached. Please contact support.'
    });
  }

  // Abuse protection: cap accepted STK pushes per phone number per hour
  const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
  const recentPhoneAttempts = await PaymentTransaction.countDocuments({
    provider: 'MPESA',
    phoneNumber: formattedPhone,
    countsTowardLimits: { $ne: false },
    createdAt: { $gte: oneHourAgo }
  });
  if (recentPhoneAttempts >= MAX_STK_PUSHES_PER_PHONE_PER_HOUR) {
    await releaseOrderPayLock(String(order._id));
    return res.status(429).json({
      success: false,
      code: 'PHONE_RATE_LIMIT',
      message: 'Too many M-Pesa prompts sent to this phone number recently. Please wait before trying again.'
    });
  }

  // Cross-order phone guard: Redis key stk:active:{phone} NX EX 90
  const phoneGuard = await acquirePhonePromptGuard(formattedPhone, String(order._id));
  if (!phoneGuard.acquired) {
    await releaseOrderPayLock(String(order._id));
    if (sessionId) {
      recordFunnelEvent({ sessionId, event: 'payment_phone_busy' }).catch(() => {});
    }
    return res.status(409).json({
      success: false,
      code: 'PHONE_BUSY',
      retryAfterSeconds: phoneGuard.retryAfterSeconds || 30,
      message: 'Your phone has another M-Pesa request in progress. Finish or cancel it, then tap Try again.'
    });
  }

  const configuration = getMpesaConfiguration();
  if (!configuration.configured) {
    console.error('❌ [M-Pesa] Configuration incomplete — missing:', configuration.missing.join(', '));
    await releasePhonePromptGuard(formattedPhone, String(order._id));
    await releaseOrderPayLock(String(order._id));
    return res.status(503).json({
      success: false,
      code: 'MPESA_NOT_CONFIGURED',
      message: 'M-Pesa payments are temporarily unavailable. Please choose another payment method or contact support.'
    });
  }

  const { totalPaid, outstanding } = await calculateOrderOutstandingBalance(order);
  if (order.status === 'paid' || order.paymentStatus === 'paid' || outstanding <= 0) {
    await releasePhonePromptGuard(formattedPhone, String(order._id));
    await releaseOrderPayLock(String(order._id));
    return res.status(200).json({
      success: true,
      status: 'paid',
      message: 'This order is already fully paid.'
    });
  }

  const amount = Math.round(Number(outstanding));
  if (!Number.isSafeInteger(amount) || amount < 1) {
    await releasePhonePromptGuard(formattedPhone, String(order._id));
    await releaseOrderPayLock(String(order._id));
    return res.status(400).json({ success: false, message: 'The order has an invalid M-Pesa payment amount.' });
  }

  if (sessionId) {
    recordFunnelEvent({ sessionId, event: 'payment_requested' }).catch(() => {});
  }

  let attempt;
  try {
    attempt = await PaymentTransaction.create({
      order: order._id,
      orderId: order._id,
      user: order.user || null,
      provider: 'MPESA',
      transactionId: `INIT-${randomUUID()}`,
      requestIdempotencyKey,
      amount,
      expectedAmount: amount,
      currency: 'KES',
      phoneNumber: formattedPhone,
      phone: formattedPhone,
      attemptNumber: previousAttemptCount + 1,
      isActive: true,
      status: 'INITIATING',
      metadata: {
        initiatedBy: req.user ? 'customer' : 'guest',
        ...(sessionId ? { sessionId } : {})
      }
    });
  } catch (error) {
    if (error.code === 11000) {
      const currentAttempt = await PaymentTransaction.findOne({
        provider: 'MPESA',
        $or: [
          { requestIdempotencyKey },
          { order: order._id, isActive: true }
        ]
      }).sort({ createdAt: -1 });
      if (currentAttempt) {
        const currentOrder = currentAttempt.order
          ? await Order.findById(currentAttempt.order)
          : order;
        if (!canAccessMpesaAttempt(currentAttempt, currentOrder, req)) {
          return res.status(404).json(ORDER_NOT_FOUND_RESPONSE);
        }
        if (String(currentAttempt.order) !== String(order._id)) {
          return res.status(409).json({
            success: false,
            message: 'This payment request key has already been used with different payment details.'
          });
        }
        return sendMpesaAttemptResponse(res, currentAttempt, currentOrder, {
          statusCode: currentAttempt.status === 'RECONCILIATION_REQUIRED' ? 202 : 200,
          message: 'An M-Pesa payment request is already recorded for this order.'
        });
      }
    }
    await releaseOrderPayLock(String(order._id));
    throw error;
  }

  try {
    const result = await initiateMpesaStkPushService(formattedPhone, amount, order.orderNumber);
    attempt.transactionId = result.CheckoutRequestID;
    attempt.checkoutRequestId = result.CheckoutRequestID;
    attempt.idempotencyKey = result.CheckoutRequestID;
    attempt.merchantRequestId = result.MerchantRequestID;
    attempt.status = 'PENDING';
    attempt.rawResponse = {
      responseCode: result.ResponseCode,
      customerMessage: result.CustomerMessage || null
    };
    await attempt.save();

    if (order.paymentStatus === 'failed') {
      order.paymentStatus = 'pending';
    }
    order.orderEvents.push({
      status: 'PAYMENT_INITIATED',
      note: `M-Pesa STK Push attempt ${attempt.attemptNumber} initiated to ${formattedPhone}.`,
      user: req.user?._id
    });
    await order.save();

    await processMpesaCallbackByCheckoutId(result.CheckoutRequestID);
    attempt = await PaymentTransaction.findById(attempt._id);

    // Enqueue delayed STK reconcile job (75 seconds after push if still PENDING)
    if (attempt && attempt.status === 'PENDING' && stkReconcileQueue) {
      const delayMs = parseInt(process.env.STK_RECONCILE_DELAY_MS, 10) || 75_000;
      stkReconcileQueue.add(
        'stkReconcile',
        {
          paymentId: attempt._id.toString(),
          checkoutRequestId: result.CheckoutRequestID,
          orderId: order._id.toString()
        },
        {
          delay: delayMs,
          jobId: `stk-reconcile-${result.CheckoutRequestID}`
        }
      ).catch((qErr) => console.warn('Could not enqueue STK reconcile job:', qErr.message));
    }

    return sendMpesaAttemptResponse(res, attempt, order, {
      message: attempt.status === 'SUCCESS'
        ? 'M-Pesa payment confirmed.'
        : 'STK prompt sent. Enter your M-Pesa PIN on your phone.'
    });
  } catch (error) {
    if (error.isPhoneBusy || error.code === 'PHONE_BUSY') {
      // Definitive Daraja subscriber lock: no push was sent.
      // Delete the unaccepted attempt so it does NOT count toward the 3 attempts per order
      // or the 5 pushes per phone per hour.
      try {
        await PaymentTransaction.deleteOne({ _id: attempt._id });
      } catch {}
      await releasePhonePromptGuard(formattedPhone, String(order._id));
      await releaseOrderPayLock(String(order._id));
      if (sessionId) {
        recordFunnelEvent({ sessionId, event: 'payment_phone_busy' }).catch(() => {});
      }
      return res.status(409).json({
        success: false,
        code: 'PHONE_BUSY',
        retryAfterSeconds: error.retryAfterSeconds || 30,
        message: 'Your phone has another M-Pesa request in progress. Finish or cancel it, then tap Try again.'
      });
    }

    if (error.code === 'MPESA_STK_REQUEST_ERROR' || error.code === 'MPESA_TOKEN_ERROR') {
      const uncertain = error.isOutcomeUnknown === true;
      attempt.status = uncertain ? 'RECONCILIATION_REQUIRED' : 'FAILED';
      attempt.isActive = uncertain;
      attempt.countsTowardLimits = uncertain;
      attempt.processedAt = uncertain ? null : new Date();
      attempt.reconciliationState = uncertain ? 'INITIATION_UNCERTAIN' : 'NONE';
      attempt.reconciliationNote = uncertain
        ? 'Daraja did not return a definitive initiation result. Verify the request before retrying.'
        : null;
      attempt.resultDesc = error.message;
      await attempt.save();
      order.orderEvents.push({
        status: uncertain ? 'PAYMENT_REVIEW_REQUIRED' : 'PAYMENT_ATTEMPT_FAILED',
        note: uncertain
          ? 'M-Pesa initiation outcome is uncertain; a duplicate prompt must not be sent until reconciled.'
          : `M-Pesa initiation failed: ${error.message}`,
        user: req.user?._id
      });
      await order.save();

      if (!uncertain) {
        await releasePhonePromptGuard(formattedPhone, String(order._id));
        await releaseOrderPayLock(String(order._id));
        const ip = req.ip || req.socket.remoteAddress;
        recordPaymentFailure(ip, req.user?.email || 'Guest', 'M-Pesa Express', error.message)
          .catch((alertError) => console.error('Payment failure alert failed:', alertError.message));
      } else if (sessionId) {
        recordFunnelEvent({ sessionId, event: 'payment_unconfirmed' }).catch(() => {});
      }

      return sendMpesaAttemptResponse(res, attempt, order, {
        statusCode: uncertain ? 202 : 503,
        success: uncertain,
        message: uncertain
          ? 'We could not confirm whether M-Pesa accepted the request. Do not retry yet; the payment needs verification.'
          : 'M-Pesa could not start the payment. You can safely retry.'
      });
    }

    // Daraja may already have accepted the request. Keep the durable attempt
    // active and require reconciliation rather than initiating another prompt.
    try {
      attempt.status = 'RECONCILIATION_REQUIRED';
      attempt.isActive = true;
      attempt.reconciliationState = 'INITIATION_UNCERTAIN';
      attempt.reconciliationNote =
        'Safaricom may have accepted the request, but the response could not be saved. Do not retry until this attempt is reconciled.';
      await attempt.save();
    } catch (persistError) {
      console.error('Could not update uncertain M-Pesa attempt:', persistError.message);
    }
    return sendMpesaAttemptResponse(res, attempt, order, {
      statusCode: 202,
      success: true,
      message: 'Payment request status is uncertain. Do not start another payment; check the order status or contact support.'
    });
  }
});

// @desc    Query M-Pesa transaction status (polling or on-demand query)
// @route   GET /api/payments/mpesa/status/:checkoutRequestId
// @access  Private
export const checkMpesaPaymentStatus = asyncHandler(async (req, res) => {
  const { checkoutRequestId } = req.params;
  const identifiers = [{ checkoutRequestId }, { transactionId: checkoutRequestId }];
  if (mongoose.Types.ObjectId.isValid(checkoutRequestId)) {
    identifiers.push({ _id: checkoutRequestId });
  }
  let attempt = await PaymentTransaction.findOne({
    provider: 'MPESA',
    $or: identifiers
  });
  return respondWithMpesaStatus(attempt, req, res);
});

export const checkMpesaPaymentById = asyncHandler(async (req, res) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.paymentId)) {
    return res.status(404).json({ success: false, message: 'M-Pesa payment attempt not found.' });
  }
  const attempt = await PaymentTransaction.findOne({
    _id: req.params.paymentId,
    provider: 'MPESA'
  });
  return respondWithMpesaStatus(attempt, req, res);
});

export const checkMpesaPaymentByIdempotencyKey = asyncHandler(async (req, res) => {
  const attempt = await PaymentTransaction.findOne({
    provider: 'MPESA',
    requestIdempotencyKey: req.params.requestIdempotencyKey
  });
  return respondWithMpesaStatus(attempt, req, res);
});

const respondWithMpesaStatus = async (attempt, req, res) => {
  if (!attempt) {
    return res.status(404).json({ success: false, message: 'M-Pesa payment attempt not found.' });
  }
  const order = attempt.order ? await Order.findById(attempt.order) : null;
  if (!order || !canAccessMpesaAttempt(attempt, order, req)) {
    return res.status(404).json(ORDER_NOT_FOUND_RESPONSE);
  }

  if (
    attempt.status === 'INITIATING' &&
    Date.now() - new Date(attempt.createdAt).getTime() > 2 * 60 * 1000
  ) {
    attempt.status = 'RECONCILIATION_REQUIRED';
    attempt.reconciliationState = 'INITIATION_UNCERTAIN';
    attempt.reconciliationNote =
      'The M-Pesa initiation response was not recorded. Verify with the gateway before retrying.';
    attempt.isActive = true;
    await attempt.save();
  }

  if (attempt.status === 'PENDING' && attempt.checkoutRequestId) {
    const queryIntervalMs = 15_000;
    const queryCutoff = new Date(Date.now() - queryIntervalMs);
    const attemptToQuery = await PaymentTransaction.findOneAndUpdate(
      {
        _id: attempt._id,
        status: 'PENDING',
        $or: [
          { lastQueriedAt: null },
          { lastQueriedAt: { $lte: queryCutoff } }
        ]
      },
      { $set: { lastQueriedAt: new Date() } },
      { new: true }
    );

    if (attemptToQuery) {
      try {
        const queryResult = await queryMpesaStkStatusService(attemptToQuery.checkoutRequestId);
        const resultCode = String(queryResult?.ResultCode ?? '');
        const callbackMetadata =
          queryResult?.Body?.stkCallback?.CallbackMetadata ||
          queryResult?.CallbackMetadata;

        if (resultCode === '0') {
          const receiptItem = callbackMetadata?.Item?.find(i => i.Name === 'MpesaReceiptNumber')?.Value;
          const phoneItem = callbackMetadata?.Item?.find(i => i.Name === 'PhoneNumber')?.Value;
          const amountItem = callbackMetadata?.Item?.find(i => i.Name === 'Amount')?.Value;

          const synthesizedMetadata = Array.isArray(callbackMetadata?.Item)
            ? callbackMetadata
            : {
                Item: [
                  { Name: 'Amount', Value: Number(amountItem) || attemptToQuery.expectedAmount || attemptToQuery.amount || order.total },
                  { Name: 'MpesaReceiptNumber', Value: receiptItem || attemptToQuery.checkoutRequestId },
                  { Name: 'TransactionDate', Value: Date.now() },
                  { Name: 'PhoneNumber', Value: phoneItem || attemptToQuery.phoneNumber }
                ]
              };

          const callbackPayload = {
            Body: {
              stkCallback: {
                MerchantRequestID: attemptToQuery.merchantRequestId,
                CheckoutRequestID: attemptToQuery.checkoutRequestId,
                ResultCode: 0,
                ResultDesc: queryResult.ResultDesc || 'The service request is processed successfully.',
                CallbackMetadata: synthesizedMetadata
              }
            }
          };
          await processMpesaCallbackPayload(callbackPayload, 'daraja-status-query');
          if (attemptToQuery.phoneNumber) {
            await releasePhonePromptGuard(attemptToQuery.phoneNumber, String(order._id));
          }
          await releaseOrderPayLock(String(order._id));
        } else if (MPESA_DEFINITIVE_FAILURE_CODES.has(resultCode)) {
          attempt.status = resultCode === '1032' ? 'CANCELLED' : 'FAILED';
          attempt.isActive = false;
          attempt.processedAt = new Date();
          attempt.resultCode = Number(resultCode);
          attempt.resultDesc = queryResult.ResultDesc || null;
          await attempt.save();
          if (attempt.phoneNumber) {
            await releasePhonePromptGuard(attempt.phoneNumber, String(order._id));
          }
          await releaseOrderPayLock(String(order._id));
        }
      } catch (queryError) {
        console.warn('M-Pesa status query failed; payment remains unresolved:', queryError.message);
      }
    }
  }

  const latestAttempt = await PaymentTransaction.findById(attempt._id);
  const latestOrder = await Order.findById(order._id);
  const isInternalTechNote = latestAttempt?.reconciliationNote &&
    (latestAttempt.reconciliationNote.includes('callback') || latestAttempt.reconciliationNote.includes('CheckoutRequestID'));
  const customerFacingMessage = (latestAttempt?.reconciliationNote && !isInternalTechNote)
    ? latestAttempt.reconciliationNote
    : latestAttempt?.resultDesc ||
      (latestAttempt?.status === 'SUCCESS'
        ? 'M-Pesa payment confirmed.'
        : latestAttempt?.status === 'RECONCILIATION_REQUIRED' || latestOrder?.paymentStatus === 'payment_reported'
          ? `We are verifying your payment for Order #${latestOrder?.orderNumber || ''}. If you received an M-Pesa confirmation SMS, please rest assured your coffee is reserved.`
          : 'M-Pesa payment is still being processed.');

  return sendMpesaAttemptResponse(res, latestAttempt, latestOrder, {
    message: customerFacingMessage
  });
};

// @desc    Lightweight order payment status polling endpoint
// @route   GET /api/orders/:id/status
// @access  Public (optionalAuth + orderAccessService)
export const reconcileOrderStkIfDue = async (order) => {
  if (
    !order ||
    ['paid', 'refunded', 'failed', 'expired'].includes(order.paymentStatus) ||
    order.orderStatus === 'cancelled' ||
    order.status === 'cancelled'
  ) {
    return null;
  }

  const latestAttempt = await PaymentTransaction.findOne({
    provider: 'MPESA',
    order: order._id
  }).sort({ createdAt: -1 });

  if (
    latestAttempt &&
    order.paymentStatus !== 'paid' &&
    ['PENDING', 'RECONCILIATION_REQUIRED'].includes(latestAttempt.status) &&
    latestAttempt.checkoutRequestId
  ) {
    const queryIntervalMs = 4_000;
    const queryCutoff = new Date(Date.now() - queryIntervalMs);
    const attemptToQuery = await PaymentTransaction.findOneAndUpdate(
      {
        _id: latestAttempt._id,
        $or: [
          { lastQueriedAt: null },
          { lastQueriedAt: { $lte: queryCutoff } }
        ]
      },
      { $set: { lastQueriedAt: new Date() } },
      { new: true }
    );

    if (attemptToQuery) {
      try {
        const queryResult = await queryMpesaStkStatusService(attemptToQuery.checkoutRequestId);
        const resultCode = String(queryResult?.ResultCode ?? '').trim();
        const callbackMetadata =
          queryResult?.Body?.stkCallback?.CallbackMetadata ||
          queryResult?.CallbackMetadata;

        if (resultCode === '0') {
          const receiptItem = callbackMetadata?.Item?.find(i => i.Name === 'MpesaReceiptNumber')?.Value;
          const phoneItem = callbackMetadata?.Item?.find(i => i.Name === 'PhoneNumber')?.Value;
          const amountItem = callbackMetadata?.Item?.find(i => i.Name === 'Amount')?.Value;

          const synthesizedMetadata = Array.isArray(callbackMetadata?.Item)
            ? callbackMetadata
            : {
                Item: [
                  { Name: 'Amount', Value: Math.round(Number(amountItem) || Number(attemptToQuery.expectedAmount || attemptToQuery.amount || order.total)) },
                  { Name: 'MpesaReceiptNumber', Value: receiptItem || attemptToQuery.checkoutRequestId },
                  { Name: 'TransactionDate', Value: Date.now() },
                  { Name: 'PhoneNumber', Value: phoneItem || attemptToQuery.phoneNumber }
                ]
              };

          const callbackPayload = {
            Body: {
              stkCallback: {
                MerchantRequestID: attemptToQuery.merchantRequestId,
                CheckoutRequestID: attemptToQuery.checkoutRequestId,
                ResultCode: 0,
                ResultDesc: queryResult.ResultDesc || 'The service request is processed successfully.',
                CallbackMetadata: synthesizedMetadata
              }
            }
          };
          await processMpesaCallbackPayload(callbackPayload, 'daraja-status-query');
          if (attemptToQuery.phoneNumber) {
            await releasePhonePromptGuard(attemptToQuery.phoneNumber, String(order._id));
          }
          await releaseOrderPayLock(String(order._id));
          return { status: 'paid', attempt: attemptToQuery };
        } else if (
          MPESA_DEFINITIVE_FAILURE_CODES.has(resultCode) ||
          (!MPESA_STILL_PROCESSING_CODES.has(resultCode) && resultCode !== '0')
        ) {
          attemptToQuery.status = resultCode === '1032' ? 'CANCELLED' : 'FAILED';
          attemptToQuery.isActive = false;
          attemptToQuery.processedAt = new Date();
          attemptToQuery.resultCode = Number.isFinite(Number(resultCode)) ? Number(resultCode) : null;
          attemptToQuery.resultDesc = getMpesaFailureDescription(resultCode, queryResult.ResultDesc);
          await attemptToQuery.save();
          if (order.paymentStatus !== 'paid') {
            await Order.updateOne(
              { _id: order._id, paymentStatus: { $ne: 'paid' } },
              { $set: { paymentStatus: 'failed' } }
            );
          }
          if (attemptToQuery.phoneNumber) {
            await releasePhonePromptGuard(attemptToQuery.phoneNumber, String(order._id));
          }
          await releaseOrderPayLock(String(order._id));
          return { status: attemptToQuery.status, attempt: attemptToQuery };
        }
      } catch (queryErr) {
        const attemptAgeMs = attemptToQuery.createdAt
          ? Math.max(0, Date.now() - new Date(attemptToQuery.createdAt).getTime())
          : 0;
        // If Daraja explicitly reports "The transaction does not Exist" after 45s,
        // the STK push expired or was never completed — stop hanging in PENDING.
        if (queryErr?.isTransactionNotFound && attemptAgeMs >= 45_000) {
          attemptToQuery.status = 'FAILED';
          attemptToQuery.isActive = false;
          attemptToQuery.processedAt = new Date();
          attemptToQuery.resultDesc = 'M-Pesa prompt expired or was not completed. Please try again.';
          await attemptToQuery.save();
          if (order.paymentStatus !== 'paid') {
            await Order.updateOne(
              { _id: order._id, paymentStatus: { $ne: 'paid' } },
              { $set: { paymentStatus: 'failed' } }
            );
          }
          if (attemptToQuery.phoneNumber) {
            await releasePhonePromptGuard(attemptToQuery.phoneNumber, String(order._id));
          }
          await releaseOrderPayLock(String(order._id));
          return { status: 'FAILED', attempt: attemptToQuery };
        }
        console.warn('M-Pesa status query in reconcileOrderStkIfDue:', queryErr.message);
      }
    }
  }
  return null;
};

export const getOrderStatus = asyncHandler(async (req, res) => {
  const { id } = req.params;
  let order = null;
  if (mongoose.Types.ObjectId.isValid(id)) {
    order = await Order.findById(id);
  }
  if (!order) {
    order = await Order.findOne({ orderNumber: String(id).trim() });
  }

  // Enforce order access rules; return identical 404 response for not found and not allowed
  if (!order || !canAccessOrder(order, req)) {
    return res.status(404).json(ORDER_NOT_FOUND_RESPONSE);
  }

  await reconcileOrderStkIfDue(order);

  const latestAttempt = await PaymentTransaction.findOne({
    provider: 'MPESA',
    order: order._id
  }).sort({ createdAt: -1 });

  // If latest attempt exceeded STK_UNCONFIRMED_TIMEOUT_MS (10 min), transition to REVIEW
  if (
    latestAttempt &&
    !['SUCCESS', 'FAILED', 'CANCELLED'].includes(latestAttempt.status) &&
    latestAttempt.reconciliationState !== 'REVIEW'
  ) {
    const preEval = evaluateAttemptRetryState(latestAttempt);
    if (preEval.exceededUnconfirmedTimeout) {
      latestAttempt.status = 'RECONCILIATION_REQUIRED';
      latestAttempt.reconciliationState = 'REVIEW';
      latestAttempt.reconciliationNote =
        latestAttempt.reconciliationNote ||
        `Payment outcome remained unconfirmed after 10 minutes for Order #${order.orderNumber}.`;
      await latestAttempt.save();
      const attemptSessionId = latestAttempt.metadata?.sessionId;
      if (attemptSessionId) {
        recordFunnelEvent({ sessionId: attemptSessionId, event: 'payment_unconfirmed' }).catch(() => {});
      }
      logPaymentEvent({
        event: 'PAYMENT_REVIEW_REQUIRED',
        checkoutRequestId: latestAttempt.checkoutRequestId || null,
        provider: 'MPESA',
        orderId: order._id,
        orderNumber: order.orderNumber,
        amount: latestAttempt.expectedAmount ?? latestAttempt.amount,
        error: latestAttempt.reconciliationNote
      });
    }
  }

  const refreshedOrder = await Order.findById(order._id).lean();
  const refreshedAttempt = latestAttempt
    ? await PaymentTransaction.findById(latestAttempt._id).lean()
    : null;

  const orderStatus = refreshedOrder.status ||
    (refreshedOrder.paymentStatus === 'paid' ? 'paid' : 'pending_payment');

  const attemptStatus = refreshedAttempt?.status ||
    (refreshedOrder.paymentStatus === 'paid' ? 'SUCCESS' : (refreshedAttempt ? 'PENDING' : 'IDLE'));

  const retryEval = evaluateAttemptRetryState(refreshedAttempt);
  const businessDisplayName = getMpesaBusinessDisplayName();

  const isOrderCancelledOrExpired =
    refreshedOrder.orderStatus === 'cancelled' ||
    refreshedOrder.status === 'cancelled' ||
    refreshedOrder.paymentStatus === 'expired';
  const isOrderFailed = refreshedOrder.paymentStatus === 'failed';
  const isOrderRefunded = refreshedOrder.paymentStatus === 'refunded';

  let resolvedUiState = 'idle';
  if (refreshedOrder.paymentStatus === 'paid') {
    resolvedUiState = 'succeeded';
  } else if (isOrderCancelledOrExpired) {
    resolvedUiState = 'expired';
  } else if (isOrderRefunded) {
    resolvedUiState = 'refunded';
  } else if (isOrderFailed) {
    resolvedUiState = 'failed';
  } else if (refreshedAttempt) {
    resolvedUiState = retryEval.uiState;
  }

  const data = {
    orderId: refreshedOrder._id,
    orderNumber: refreshedOrder.orderNumber,
    status: orderStatus,
    orderStatus,
    paymentStatus: refreshedOrder.paymentStatus,
    attemptStatus: isOrderFailed ? 'FAILED' : attemptStatus,
    uiState: resolvedUiState,
    canRetry: refreshedOrder.paymentStatus === 'paid' || isOrderCancelledOrExpired || isOrderRefunded
      ? false
      : (isOrderFailed ? true : retryEval.canRetry),
    retryAfterSeconds: isOrderFailed ? 0 : retryEval.retryAfterSeconds,
    isUnknownOutcome: isOrderFailed || isOrderCancelledOrExpired ? false : retryEval.isUnknownOutcome,
    isReviewRequired: isOrderFailed || isOrderCancelledOrExpired ? false : retryEval.isReviewRequired,
    warningMessage: isOrderFailed || isOrderCancelledOrExpired ? null : retryEval.warningMessage,
    businessDisplayName,
    manualClaimSubmitted: Boolean(refreshedAttempt?.manualClaim?.submitted || refreshedOrder?.paymentReporting?.reported),
    paymentId: refreshedAttempt?._id || null,
    checkoutRequestId: refreshedAttempt?.checkoutRequestId || null,
    receiptNumber: refreshedOrder.receipt?.receiptNumber || refreshedAttempt?.mpesaReceiptNumber || null,
    resultCode: refreshedAttempt?.resultCode ?? null,
    message: isOrderCancelledOrExpired
      ? 'This order has expired or was cancelled. You can place a new order.'
      : isOrderFailed
        ? (refreshedAttempt?.resultDesc || 'M-Pesa payment was not completed. You can try again below.')
        : retryEval.isReviewRequired || refreshedOrder.paymentStatus === 'payment_reported'
          ? `We are verifying your payment for Order #${refreshedOrder.orderNumber}. If you received an M-Pesa confirmation SMS, please rest assured your coffee is reserved.`
          : (refreshedAttempt?.reconciliationNote && !refreshedAttempt.reconciliationNote.includes('callback') && !refreshedAttempt.reconciliationNote.includes('CheckoutRequestID'))
            ? refreshedAttempt.reconciliationNote
            : refreshedAttempt?.resultDesc ||
              (refreshedOrder.paymentStatus === 'paid'
                ? 'Payment confirmed.'
                : attemptStatus === 'FAILED' || attemptStatus === 'CANCELLED'
                  ? 'M-Pesa payment was not completed.'
                  : 'Check your phone for the M-Pesa prompt.'),
    total: refreshedOrder.total
  };

  return res.status(200).json({
    success: true,
    ...data,
    data
  });
});

// @desc    Manual payment claim fallback ("I've paid but it isn't confirmed")
// @route   POST /api/orders/:id/claim-payment
// @access  Public (optionalAuth + orderAccessService)
export const submitManualPaymentClaim = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const rawOrderNumber = String(req.body?.orderNumber || '').trim().toUpperCase();
  const rawMpesaCode = String(req.body?.mpesaCode || '').trim().toUpperCase();
  const rawNotes = String(req.body?.notes || '').trim().slice(0, 300);
  const sessionId = req.body?.sessionId || req.get('X-Funnel-Session') || null;

  if (!rawMpesaCode || !/^[A-Z0-9]{8,15}$/.test(rawMpesaCode)) {
    return res.status(400).json({
      success: false,
      code: 'INVALID_MPESA_CODE',
      message: 'Enter a valid M-Pesa confirmation code (e.g. QKH7123456).'
    });
  }

  let order = null;
  if (mongoose.Types.ObjectId.isValid(id)) {
    order = await Order.findById(id);
  }
  if (!order) {
    order = await Order.findOne({ orderNumber: String(id).trim() });
  }
  if (!order || !canAccessOrder(order, req)) {
    return res.status(404).json(ORDER_NOT_FOUND_RESPONSE);
  }

  if (rawOrderNumber && rawOrderNumber !== String(order.orderNumber || '').toUpperCase()) {
    return res.status(400).json({
      success: false,
      code: 'ORDER_NUMBER_MISMATCH',
      message: 'The order number entered does not match this order.'
    });
  }

  if (order.paymentStatus === 'paid') {
    return res.status(200).json({
      success: true,
      alreadyPaid: true,
      message: 'This order is already marked as paid.',
      orderNumber: order.orderNumber,
      status: order.status
    });
  }

  const cleanMpesaCode = normalizeMpesaTransactionCode(rawMpesaCode);

  const priorRejections = Number(order.paymentReporting?.rejectionCount || 0);
  if (order.orderStatus === 'cancelled' || order.status === 'cancelled' || priorRejections >= 3) {
    return res.status(400).json({
      success: false,
      code: 'MAX_ATTEMPTS_EXCEEDED',
      message: 'This order has exceeded the maximum of 3 payment code verification attempts.'
    });
  }

  const rejectedOnThisOrder = (order.paymentReporting?.rejectedHistory || []).map(h =>
    normalizeMpesaTransactionCode(h?.mpesaCode)
  );
  if (
    rejectedOnThisOrder.includes(cleanMpesaCode) ||
    (order.paymentReporting?.lastRejectedCode &&
      normalizeMpesaTransactionCode(order.paymentReporting.lastRejectedCode) === cleanMpesaCode)
  ) {
    return res.status(400).json({
      success: false,
      code: 'CODE_PREVIOUSLY_REJECTED',
      message: `M-Pesa code ${cleanMpesaCode} was already checked and not found on our bank statement. Please enter the correct code.`
    });
  }

  // Check if code was already verified on ANOTHER order
  const existingVerified = mongoose.connection?.readyState === 1
    ? await VerifiedPayment.findOne({
        transactionId: cleanMpesaCode,
        orderId: { $ne: order._id }
      })
    : null;

  if (existingVerified) {
    return res.status(400).json({
      success: false,
      code: 'CODE_ALREADY_USED',
      message: 'This M-Pesa transaction code has already been used. Please check your M-Pesa confirmation SMS and enter the correct code.'
    });
  }

  // Check if code is currently pending verification on ANOTHER active order
  const existingPendingOrder = mongoose.connection?.readyState === 1
    ? await Order.findOne({
        _id: { $ne: order._id },
        'paymentReporting.mpesaCode': cleanMpesaCode,
        paymentStatus: { $in: ['payment_reported', 'partially_paid'] },
        orderStatus: { $nin: ['cancelled'] }
      })
    : null;

  if (existingPendingOrder) {
    return res.status(400).json({
      success: false,
      code: 'CODE_ALREADY_USED',
      message: 'This M-Pesa transaction code is already awaiting verification for another order. Please check your confirmation SMS and enter the correct code.'
    });
  }

  const now = new Date();
  let attempt = await PaymentTransaction.findOne({
    provider: 'MPESA',
    order: order._id
  }).sort({ createdAt: -1 });

  const claimNote = `Customer submitted M-Pesa confirmation code ${rawMpesaCode} for manual statement verification.`;

  if (attempt) {
    attempt.status = 'RECONCILIATION_REQUIRED';
    attempt.reconciliationState = 'REVIEW';
    attempt.reconciliationNote = claimNote;
    attempt.manualClaim = {
      submitted: true,
      mpesaCode: rawMpesaCode,
      orderNumber: order.orderNumber,
      submittedAt: now,
      notes: rawNotes || null
    };
    await attempt.save();
  } else {
    attempt = await PaymentTransaction.create({
      order: order._id,
      orderId: order._id,
      user: order.user || null,
      provider: 'MPESA',
      transactionId: `CLAIM-${randomUUID()}`,
      amount: order.total,
      expectedAmount: order.total,
      currency: 'KES',
      phoneNumber: order.contact?.phone || order.shippingAddress?.phone || null,
      phone: order.contact?.phone || order.shippingAddress?.phone || null,
      attemptNumber: 1,
      isActive: true,
      countsTowardLimits: false,
      status: 'RECONCILIATION_REQUIRED',
      reconciliationState: 'REVIEW',
      reconciliationNote: claimNote,
      manualClaim: {
        submitted: true,
        mpesaCode: rawMpesaCode,
        orderNumber: order.orderNumber,
        submittedAt: now,
        notes: rawNotes || null
      }
    });
  }

  // Record claim on order for admin visibility without marking order paid (preserving rejection history)
  order.paymentReporting = {
    ...(order.paymentReporting?.toObject ? order.paymentReporting.toObject() : (order.paymentReporting || {})),
    reported: true,
    reportedAt: now,
    mpesaCode: rawMpesaCode,
    customerPhone: order.contact?.phone || order.shippingAddress?.phone || '',
    notes: rawNotes || 'Transferred via Diamond Trust Bank (DTB) Paybill 516600 (Acc: 934558)',
    reportedCount: (order.paymentReporting?.reportedCount || 0) + 1,
    lastRejectedCode: null,
    lastRejectionReason: null
  };
  if (order.paymentStatus === 'pending') {
    order.paymentStatus = 'payment_reported';
  }
  order.paymentMethod = 'paybill';

  order.orderEvents.push({
    status: 'PAYMENT_CLAIM_SUBMITTED',
    note: `Payment reported by customer via DTB Paybill (M-Pesa Code: ${rawMpesaCode}). Awaiting admin statement verification.`,
    timestamp: now
  });
  await order.save();

  if (sessionId) {
    recordFunnelEvent({ sessionId, event: 'payment_claim_submitted' }).catch(() => {});
  }

  logPaymentEvent({
    event: 'PAYMENT_REVIEW_REQUIRED',
    checkoutRequestId: attempt.checkoutRequestId || null,
    mpesaReceiptNumber: rawMpesaCode,
    orderId: order._id,
    orderNumber: order.orderNumber,
    amount: order.total,
    provider: 'MPESA',
    error: claimNote
  });

  try {
    const { createAlert } = await import('../models/AdminAlert.js');
    await createAlert(
      'warning',
      'payment_review',
      `Manual M-Pesa claim (${rawMpesaCode}) submitted for Order #${order.orderNumber} (KES ${order.total}). Verify against M-Pesa statement.`,
      { orderId: order._id, orderNumber: order.orderNumber, mpesaCode: rawMpesaCode }
    );
  } catch {}

  // Dispatch "Order Confirmed — Awaiting Payment Verification" email to customer
  const customerEmail = order.shippingAddress?.email || order.user?.email || order.contact?.email;
  const customerName = order.contact?.name ||
    order.shippingAddress?.name ||
    order.shippingAddress?.firstName ||
    order.user?.firstName ||
    'Valued Customer';
  if (customerEmail) {
    try {
      const { getPaymentReportReceivedCustomerEmail } = await import('../utils/emailTemplates.js');
      const { sendEmail } = await import('../utils/emailService.js');
      const Settings = (await import('../models/Settings.js')).default;
      let logoUrl;
      try {
        const settings = await Settings.getSettings();
        logoUrl = settings?.store?.logo;
      } catch (_) {}

      const emailHtml = getPaymentReportReceivedCustomerEmail(
        customerName,
        order.orderNumber,
        rawMpesaCode,
        logoUrl,
        order._id
      );

      sendEmail({
        to: customerEmail,
        subject: `Order #${order.orderNumber} Confirmed — Awaiting Payment Verification`,
        html: emailHtml
      }).catch(err => console.error('Failed to send claim customer email:', err.message));
    } catch (e) {
      console.error('Error dispatching claim customer email:', e.message);
    }
  }

  return res.status(200).json({
    success: true,
    message: 'Your M-Pesa confirmation code has been recorded for verification. Our team will verify it against the M-Pesa statement.',
    data: {
      orderId: order._id,
      orderNumber: order.orderNumber,
      mpesaCode: rawMpesaCode,
      status: order.status,
      paymentStatus: order.paymentStatus,
      reconciliationState: 'REVIEW'
    }
  });
});

// @desc    Create PayPal checkout order with JIT conversion from KES to USD
// @route   POST /api/payments/paypal/create-order
// @access  Private
export const createPayPalOrder = asyncHandler(async (req, res) => {
  const { orderId, returnUrl, cancelUrl } = req.body;

  console.log(`💳 Creating PayPal order for Order ID: ${orderId}`);

  // 1. Find the order
  const order = await Order.findById(orderId);
  if (!order) {
    return res.status(404).json({ success: false, message: 'Order not found' });
  }

  if (order.paymentStatus === 'paid') {
    return res.status(400).json({ success: false, message: 'Order is already paid' });
  }

  try {
    // 2. Perform JIT exchange rate conversion (KES -> USD)
    const amountInUSD = await convertKEStoUSD(order.total);
    console.log(`🔄 JIT Conversion: KES ${order.total} converted to USD ${amountInUSD}`);

    // 3. Create Order via PayPal REST API V2
    const paypalOrder = await createPayPalOrderService(amountInUSD, order.orderNumber, returnUrl, cancelUrl);
    const paypalOrderId = paypalOrder.id;

    // 4. Update order with PayPal order ID as temporary transaction ID
    order.transactionId = paypalOrderId;
    order.orderEvents.push({
      status: 'PAYMENT_INITIATED',
      note: `PayPal checkout session created. PayPal Order ID: ${paypalOrderId}. Amount: $${amountInUSD} USD`,
      user: req.user?._id
    });
    await order.save();

    // 5. Create PENDING transaction record
    await PaymentTransaction.create({
      order: order._id,
      provider: 'PAYPAL',
      transactionId: paypalOrderId,
      amount: order.total,
      currency: 'KES',
      status: 'PENDING',
      rawResponse: paypalOrder,
      metadata: { amountUSD: amountInUSD }
    });

    // 6. Find checkout/approval link
    const approvalLink = paypalOrder.links.find(link => link.rel === 'approve')?.href;

    res.json({
      success: true,
      paypalOrderId,
      approvalUrl: approvalLink,
      amountInUSD
    });

  } catch (error) {
    console.error('❌ PayPal Order creation failed:', error.message);

    // Track failure in alert monitor
    const ip = req.ip || req.headers['x-forwarded-for'] || req.socket.remoteAddress;
    const userEmail = req.user ? req.user.email : 'Guest';
    recordPaymentFailure(ip, userEmail, 'PayPal Order Creation', error.message).catch(e => console.error('Alert monitor fail:', e));

    res.status(500).json({
      success: false,
      message: error.message || 'PayPal checkout initialization failed'
    });
  }
});

// @desc    Capture PayPal checkout payment
// @route   POST /api/payments/paypal/capture-order
// @access  Private
export const capturePayPalOrder = asyncHandler(async (req, res) => {
  const { paypalOrderId } = req.body;

  if (!paypalOrderId) {
    return res.status(400).json({ success: false, message: 'PayPal Order ID is required' });
  }

  console.log(`💰 Capturing PayPal Order: ${paypalOrderId}`);

  // 1. Find the transaction
  const tx = await PaymentTransaction.findOne({ transactionId: paypalOrderId, provider: 'PAYPAL' });
  if (!tx) {
    return res.status(404).json({ success: false, message: 'Payment transaction not found for this PayPal Order ID' });
  }

  // 2. Find the order
  const order = await Order.findById(tx.order);
  if (!order) {
    return res.status(404).json({ success: false, message: 'Associated order not found' });
  }

  if (order.paymentStatus === 'paid') {
    return res.json({ success: true, message: 'Order is already marked as paid' });
  }

  try {
    // 3. Send capture request to PayPal REST API V2
    const captureResult = await capturePayPalOrderService(paypalOrderId);
    const status = captureResult.status;

    if (status === 'COMPLETED') {
      // 4. Update payment transaction log to SUCCESS
      tx.status = 'SUCCESS';
      tx.rawResponse = captureResult;
      await tx.save();

      // 5. Complete order status
      order.paymentStatus = 'paid';
      order.orderEvents.push({
        status: 'PAYMENT_CONFIRMED',
        note: `PayPal payment captured successfully. PayPal Transaction ID: ${paypalOrderId}`,
        user: req.user?._id
      });
      await order.save();

      console.log(`✅ PayPal Order ${order.orderNumber} captured successfully!`);
      sendOrderConfirmationEmailHelper(order).catch(err => console.error('Error sending payment-triggered email:', err));
      res.json({
        success: true,
        message: 'PayPal payment processed successfully',
        orderId: order._id,
        orderNumber: order.orderNumber
      });
    } else {
      // Capture succeeded but status is not completed yet (pending capture)
      tx.status = 'PENDING';
      tx.rawResponse = captureResult;
      await tx.save();

      res.json({
        success: true,
        message: `PayPal capture status: ${status}. Waiting for final settlement.`,
        status: 'PENDING'
      });
    }

  } catch (error) {
    console.error('❌ PayPal Capture failed:', error.message);

    // Track failure in alert monitor
    const ip = req.ip || req.headers['x-forwarded-for'] || req.socket.remoteAddress;
    const userEmail = req.user ? req.user.email : 'Guest';
    recordPaymentFailure(ip, userEmail, 'PayPal Capture Failed', error.message).catch(e => console.error('Alert monitor fail:', e));
    
    tx.status = 'FAILED';
    await tx.save();

    order.paymentStatus = 'failed';
    order.orderEvents.push({
      status: 'PAYMENT_FAILED',
      note: `PayPal payment capture failed: ${error.message}`,
      user: req.user?._id
    });
    await order.save();

    res.status(500).json({
      success: false,
      message: error.message || 'PayPal capture process failed'
    });
  }
});

// @desc    Process Card Payment (Simulated)
// @route   POST /api/payments/card
// @access  Private
export const processCardPayment = asyncHandler(async (req, res) => {
  if (process.env.NODE_ENV === 'production') {
    return res.status(503).json({
      success: false,
      message: 'Card payments are not configured. Please choose another payment method.'
    });
  }

  const { orderId, cardDetails } = req.body;

  console.log(`💳 Processing Simulated Card Payment for Order: ${orderId}`);

  const order = await Order.findById(orderId);
  if (!order) {
    return res.status(404).json({ success: false, message: 'Order not found' });
  }
  if (String(order.user) !== String(req.user?._id) && !isPaymentAdmin(req.user)) {
    return res.status(403).json({ success: false, message: 'You are not authorized to pay for this order.' });
  }

  if (order.paymentStatus === 'paid') {
    return res.status(400).json({ success: false, message: 'Order is already paid' });
  }

  const transactionId = `STRP-${Date.now()}-${Math.random().toString(36).substr(2, 6).toUpperCase()}`;

  const transaction = await PaymentTransaction.create({
    order: order._id,
    provider: 'STRIPE',
    transactionId: transactionId,
    amount: order.total,
    currency: 'KES',
    status: 'SUCCESS',
    rawResponse: { simulation: true, method: 'card' },
    metadata: {
      cardBrand: cardDetails?.brand || 'visa',
      last4: cardDetails?.cardNumber?.slice(-4) || 'XXXX'
    }
  });

  order.paymentStatus = 'paid';
  order.transactionId = transactionId;
  order.orderEvents.push({
    status: 'PAYMENT_CONFIRMED',
    note: `Card payment simulated successfully. Transaction: ${transactionId}`,
    user: req.user?._id
  });
  await order.save();

  console.log(`✅ Order ${order.orderNumber} PAID via simulated card.`);
  sendOrderConfirmationEmailHelper(order).catch(err => console.error('Error sending payment-triggered email:', err));
  res.json({
    success: true,
    message: 'Card payment processed successfully',
    data: { transactionId, transaction: transaction._id }
  });
});
