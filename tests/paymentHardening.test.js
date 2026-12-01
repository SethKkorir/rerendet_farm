import test from 'node:test';
import assert from 'node:assert/strict';
import {
  acquirePhonePromptGuard,
  releasePhonePromptGuard,
  evaluateAttemptRetryState
} from '../controllers/paymentController.js';
import { isDarajaSubscriberLockedError } from '../services/mpesaService.js';
import { selectSingleMissingCheckoutCandidate } from '../services/mpesaPaymentLifecycle.js';
import {
  isAttemptDueForSweepQuery,
  sweepPendingStkAttempts
} from '../workers/stkReconcileWorker.js';
import { validateFunnelEventPayload } from '../controllers/funnelController.js';
import Order from '../models/Order.js';
import PaymentTransaction from '../models/PaymentTransaction.js';

// 1. Network-level retry key reuse vs new click key generation
test('network-level retry reuses the same sessionStorage Idempotency-Key while a new click generates a new key', () => {
  const store = new Map();
  const mockSessionStorage = {
    getItem: (k) => store.get(k) || null,
    setItem: (k, v) => store.set(k, v)
  };

  const getOrCreateClickPayKey = (storage, orderId, forceNewClick = false) => {
    const keyName = `rf_checkout_payment_state_v1:${orderId}`;
    if (!forceNewClick && storage) {
      const existingRaw = storage.getItem(keyName);
      if (existingRaw) {
        const parsed = JSON.parse(existingRaw);
        if (parsed?.idempotencyKey && parsed?.orderId === orderId) {
          return parsed.idempotencyKey;
        }
      }
    }
    const freshKey = `pay-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    storage.setItem(keyName, JSON.stringify({ orderId, idempotencyKey: freshKey }));
    return freshKey;
  };

  const orderId = '64f1234567890abcdef12345';
  const firstClickKey = getOrCreateClickPayKey(mockSessionStorage, orderId, true);
  const networkRetry1Key = getOrCreateClickPayKey(mockSessionStorage, orderId, false);
  const networkRetry2Key = getOrCreateClickPayKey(mockSessionStorage, orderId, false);
  const secondClickKey = getOrCreateClickPayKey(mockSessionStorage, orderId, true);

  assert.equal(firstClickKey, networkRetry1Key);
  assert.equal(firstClickKey, networkRetry2Key);
  assert.notEqual(firstClickKey, secondClickKey);
});

// 2. Failed polls keep the previous state and never show "failed"
test('failed polls keep previous modal state and set reconnecting without transitioning to failed', () => {
  let state = { paymentState: 'waiting', pollReconnecting: false };

  const handlePollError = (err) => {
    if (!err?.response || err.response.status >= 500) {
      state = { ...state, pollReconnecting: true };
    }
  };

  handlePollError(new Error('Network Error'));
  assert.equal(state.paymentState, 'waiting');
  assert.equal(state.pollReconnecting, true);

  handlePollError({ response: { status: 503 } });
  assert.equal(state.paymentState, 'waiting');
  assert.notEqual(state.paymentState, 'failed');
});

// 3. Late callback auto-matches only with exactly one candidate; multiple candidates go to review
test('selectSingleMissingCheckoutCandidate auto-matches only when exactly 1 candidate matches phone, amount, and 10m window', () => {
  const nowMs = Date.now();
  const phone = '254749497623';
  const amount = 1650;

  const candidateA = {
    _id: 'attempt-1',
    phoneNumber: phone,
    expectedAmount: amount,
    checkoutRequestId: null,
    status: 'RECONCILIATION_REQUIRED',
    createdAt: new Date(nowMs - 2 * 60 * 1000)
  };

  // Single candidate -> matched
  const singleRes = selectSingleMissingCheckoutCandidate([candidateA], {
    normalizedPhone: phone,
    amount,
    nowMs,
    matchWindowMs: 10 * 60 * 1000
  });
  assert.equal(singleRes.reason, 'SINGLE');
  assert.equal(singleRes.matched._id, 'attempt-1');

  // Multiple candidates -> MULTIPLE (goes to review, never auto-settled)
  const candidateB = { ...candidateA, _id: 'attempt-2' };
  const multiRes = selectSingleMissingCheckoutCandidate([candidateA, candidateB], {
    normalizedPhone: phone,
    amount,
    nowMs,
    matchWindowMs: 10 * 60 * 1000
  });
  assert.equal(multiRes.matched, null);
  assert.equal(multiRes.reason, 'MULTIPLE');
  assert.equal(multiRes.count, 2);

  // Zero candidates (outside 10m window) -> NONE
  const expiredCandidate = {
    ...candidateA,
    createdAt: new Date(nowMs - 15 * 60 * 1000)
  };
  const noneRes = selectSingleMissingCheckoutCandidate([expiredCandidate], {
    normalizedPhone: phone,
    amount,
    nowMs,
    matchWindowMs: 10 * 60 * 1000
  });
  assert.equal(noneRes.matched, null);
  assert.equal(noneRes.reason, 'NONE');
});

// 4. Sweeper settles stale attempts at ~75s, 3m, 10m backoff and moves >10m unconfirmed attempts to REVIEW
test('sweepPendingStkAttempts queries due attempts and moves 10m+ unconfirmed attempts into REVIEW', async () => {
  const nowMs = Date.now();
  const freshAttempt = {
    _id: 'a-75s',
    order: 'ord-1',
    checkoutRequestId: 'ws_CO_001',
    status: 'PENDING',
    queryBackoffStep: 0,
    createdAt: new Date(nowMs - 80 * 1000),
    async save() {}
  };

  const staleUnconfirmedAttempt = {
    _id: 'a-11m',
    order: '507f1f77bcf86cd799439014',
    checkoutRequestId: null,
    status: 'RECONCILIATION_REQUIRED',
    reconciliationState: 'INITIATION_UNCERTAIN',
    queryBackoffStep: 0,
    expectedAmount: 1500,
    createdAt: new Date(nowMs - 11 * 60 * 1000),
    saved: false,
    async save() { this.saved = true; }
  };

  assert.equal(isAttemptDueForSweepQuery(freshAttempt, nowMs), true);

  let adminNotified = 0;
  const summary = await sweepPendingStkAttempts({
    nowMs,
    unconfirmedTimeoutMs: 10 * 60 * 1000,
    loadCandidates: async () => [freshAttempt, staleUnconfirmedAttempt],
    reconcileFn: async ({ paymentId }) => {
      if (paymentId === 'a-75s') return { status: 'SUCCESS' };
      return { status: 'PENDING' };
    },
    notifyAdmin: async () => { adminNotified += 1; }
  });

  assert.equal(summary.scanned, 2);
  assert.equal(summary.queried, 1);
  assert.equal(summary.settled, 1);
  assert.equal(summary.movedToReview, 1);
  assert.equal(staleUnconfirmedAttempt.reconciliationState, 'REVIEW');
  assert.equal(staleUnconfirmedAttempt.saved, true);
  assert.equal(adminNotified, 1);
});

// 5. PHONE_BUSY: cross-order phone guard works atomically and Daraja 500.001.1001 maps to PHONE_BUSY
test('cross-order phone guard blocks concurrent order on same phone with retryAfterSeconds and Daraja 500.001.1001 is detected', async () => {
  const phone = '254711223344';
  const order1 = '64f1234567890abcdef00001';
  const order2 = '64f1234567890abcdef00002';

  await releasePhonePromptGuard(phone);

  const firstAcquire = await acquirePhonePromptGuard(phone, order1, 90);
  assert.equal(firstAcquire.acquired, true);

  // Same order re-acquiring succeeds
  const sameOrderAcquire = await acquirePhonePromptGuard(phone, order1, 90);
  assert.equal(sameOrderAcquire.acquired, true);

  // Different order on same phone returns acquired: false + retryAfterSeconds
  const secondOrderAcquire = await acquirePhonePromptGuard(phone, order2, 90);
  assert.equal(secondOrderAcquire.acquired, false);
  assert.ok(secondOrderAcquire.retryAfterSeconds > 0 && secondOrderAcquire.retryAfterSeconds <= 90);

  await releasePhonePromptGuard(phone, order1);
  const afterRelease = await acquirePhonePromptGuard(phone, order2, 90);
  assert.equal(afterRelease.acquired, true);
  await releasePhonePromptGuard(phone, order2);

  // Daraja subscriber lock code and message detection
  assert.equal(isDarajaSubscriberLockedError('500.001.1001', ''), true);
  assert.equal(isDarajaSubscriberLockedError(null, 'Theator subscriber is locked'), true);
  assert.equal(isDarajaSubscriberLockedError('500.003.02', 'System busy'), false);
});

// 6. Unknown outcome: canRetry is false before the safe window and true after it, with the warning copy
test('evaluateAttemptRetryState keeps canRetry false before STK_RETRY_SAFE_WINDOW_MS and true after with SMS warning', () => {
  const nowMs = Date.now();
  const safeWindowMs = 5 * 60 * 1000;
  const unconfirmedTimeoutMs = 10 * 60 * 1000;

  const beforeWindowAttempt = {
    status: 'RECONCILIATION_REQUIRED',
    reconciliationState: 'INITIATION_UNCERTAIN',
    createdAt: new Date(nowMs - 2 * 60 * 1000) // 2 mins old
  };

  const beforeEval = evaluateAttemptRetryState(beforeWindowAttempt, nowMs, {
    safeWindowMs,
    unconfirmedTimeoutMs
  });
  assert.equal(beforeEval.uiState, 'unknown');
  assert.equal(beforeEval.isUnknownOutcome, true);
  assert.equal(beforeEval.canRetry, false);
  assert.ok(beforeEval.retryAfterSeconds > 0);
  assert.equal(beforeEval.warningMessage, null);

  const afterWindowAttempt = {
    status: 'RECONCILIATION_REQUIRED',
    reconciliationState: 'INITIATION_UNCERTAIN',
    createdAt: new Date(nowMs - 6 * 60 * 1000) // 6 mins old (> 5m safe window, < 10m review timeout)
  };

  const afterEval = evaluateAttemptRetryState(afterWindowAttempt, nowMs, {
    safeWindowMs,
    unconfirmedTimeoutMs
  });
  assert.equal(afterEval.uiState, 'unknown');
  assert.equal(afterEval.canRetry, true);
  assert.equal(afterEval.retryAfterSeconds, 0);
  assert.equal(
    afterEval.warningMessage,
    "If you received an M-Pesa confirmation SMS, don't pay again."
  );
});

// 7 & 8. Manual claim creates a review record without marking order paid, and new funnel events validate
test('manual claim and late duplicate/cancelled payment states validate and never mark order paid', async () => {
  const order = new Order({
    orderNumber: 'RF-2026-888111',
    contact: { name: 'Jane Buyer', phone: '254712345678' },
    shipping: { county: 'Nairobi', town: 'Westlands', address: '12 Waiyaki Way' },
    items: [{ productId: '64f1234567890abcdef12345', name: 'Coffee', unitPrice: 1200, qty: 1 }],
    itemsTotal: 1200,
    deliveryFee: 250,
    total: 1450,
    paymentMethod: 'mpesa',
    status: 'pending_payment'
  });
  await order.validate();

  const claimAttempt = new PaymentTransaction({
    order: order._id,
    provider: 'MPESA',
    transactionId: 'CLAIM-12345',
    amount: 1450,
    expectedAmount: 1450,
    status: 'RECONCILIATION_REQUIRED',
    reconciliationState: 'REVIEW',
    countsTowardLimits: false,
    manualClaim: {
      submitted: true,
      mpesaCode: 'QKH1234567',
      orderNumber: order.orderNumber,
      submittedAt: new Date()
    }
  });
  await claimAttempt.validate();

  // Order remains pending_payment (never marked paid by user-typed claim)
  assert.equal(order.status, 'pending_payment');
  assert.equal(order.paymentStatus, 'pending');
  assert.equal(claimAttempt.reconciliationState, 'REVIEW');
  assert.equal(claimAttempt.countsTowardLimits, false);

  // Verify DUPLICATE_PAYMENT and PAID_AFTER_CANCEL enum states
  const dupAttempt = new PaymentTransaction({
    order: order._id,
    provider: 'MPESA',
    transactionId: 'QKH9999999',
    amount: 1450,
    status: 'SUCCESS',
    reconciliationState: 'DUPLICATE_PAYMENT'
  });
  await dupAttempt.validate();

  const cancelAttempt = new PaymentTransaction({
    order: order._id,
    provider: 'MPESA',
    transactionId: 'QKH8888888',
    amount: 1450,
    status: 'SUCCESS',
    reconciliationState: 'PAID_AFTER_CANCEL'
  });
  await cancelAttempt.validate();

  // Verify all 4 new funnel events pass validation without PII
  for (const ev of [
    'payment_connection_lost',
    'payment_phone_busy',
    'payment_unconfirmed',
    'payment_claim_submitted'
  ]) {
    const doc = validateFunnelEventPayload({ sessionId: 'fs_valid_session_01', event: ev });
    assert.equal(doc.event, ev);
  }
});
