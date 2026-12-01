import test from 'node:test';
import assert from 'node:assert/strict';
import { hashToken } from '../services/cartService.js';
import {
  canAccessOrder,
  constantTimeEqualHex,
  ORDER_NOT_FOUND_RESPONSE
} from '../services/orderAccessService.js';
import {
  acquireOrderPayLock,
  releaseOrderPayLock
} from '../controllers/paymentController.js';
import { reconcileStkAttempt } from '../workers/stkReconcileWorker.js';
import {
  mockSmsProvider,
  sendReceiptSms,
  buildOrderReceiptSmsText
} from '../services/smsService.js';

test('constantTimeEqualHex compares SHA-256 hex digests safely', () => {
  const tokenA = 'guest_secret_token_a_12345678901234567890123';
  const tokenB = 'guest_secret_token_b_12345678901234567890123';
  const hashA = hashToken(tokenA);
  const hashB = hashToken(tokenB);

  assert.equal(constantTimeEqualHex(hashA, hashA), true);
  assert.equal(constantTimeEqualHex(hashA, hashB), false);
  assert.equal(constantTimeEqualHex('short', hashB), false);
});

test('canAccessOrder enforces guest session, accessToken, and orderNumber + phone rules and denies bare ID access', () => {
  const guestToken = 'guest_secret_token_a_12345678901234567890123';
  const accessToken = 'tracking_link_token_1234567890';
  const order = {
    _id: '64f1234567890abcdef12345',
    orderNumber: 'RF-2026-000123',
    guestTokenHash: hashToken(guestToken),
    accessTokenHash: hashToken(accessToken),
    contact: {
      name: 'Seth Korir',
      phone: '254749497623'
    }
  };

  // 1. Denied when accessed by bare ID with no session, token, or phone
  assert.equal(canAccessOrder(order, { params: { id: order._id } }), false);

  // 2. Denied when accessed with a different guest session
  assert.equal(
    canAccessOrder(order, { guest: { token: 'different_guest_token_1234567890123456789012' } }),
    false
  );

  // 3. Allowed when accessed with the same guest session
  assert.equal(canAccessOrder(order, { guest: { token: guestToken } }), true);

  // 4. Allowed when accessed with the valid accessToken from confirmation/SMS link
  assert.equal(canAccessOrder(order, { query: { token: accessToken } }), true);

  // 5. Denied when accessed with a wrong accessToken
  assert.equal(canAccessOrder(order, { query: { token: 'wrong_token' } }), false);

  // 6. Allowed via Track Order using orderNumber + matching phone (normalized)
  assert.equal(
    canAccessOrder(order, {
      params: { id: 'RF-2026-000123' },
      query: { phone: '0749 497 623' }
    }),
    true
  );

  // 7. Denied via Track Order when phone does not match
  assert.equal(
    canAccessOrder(order, {
      params: { id: 'RF-2026-000123' },
      query: { phone: '0712 345 678' }
    }),
    false
  );

  // 8. Not found and not allowed share the exact same response object
  assert.deepEqual(ORDER_NOT_FOUND_RESPONSE, {
    success: false,
    message: 'Order not found.'
  });
});

test('acquireOrderPayLock prevents double STK push within lock window and releases cleanly', async () => {
  const orderId = '64f1234567890abcdef99999';
  await releaseOrderPayLock(orderId);

  const first = await acquireOrderPayLock(orderId, 60);
  const second = await acquireOrderPayLock(orderId, 60);

  assert.equal(first, true);
  assert.equal(second, false);

  await releaseOrderPayLock(orderId);
  const third = await acquireOrderPayLock(orderId, 60);
  assert.equal(third, true);
  await releaseOrderPayLock(orderId);
});

test('reconcileStkAttempt settles a pending STK attempt via Daraja STK Query when callback is delayed', async () => {
  let settledPayload = null;
  let unlockedOrderId = null;

  const mockAttempt = {
    _id: '64f1234567890abcdef11111',
    order: '64f1234567890abcdef22222',
    status: 'PENDING',
    checkoutRequestId: 'ws_CO_17112026120000123456',
    merchantRequestId: '29115-34620561-1',
    async save() {}
  };

  const result = await reconcileStkAttempt(
    { paymentId: mockAttempt._id, checkoutRequestId: mockAttempt.checkoutRequestId },
    {
      findAttempt: async () => mockAttempt,
      queryStk: async () => ({
        ResultCode: '0',
        ResultDesc: 'The service request is processed successfully.',
        CallbackMetadata: {
          Item: [
            { Name: 'Amount', Value: 1650 },
            { Name: 'MpesaReceiptNumber', Value: 'QKH9876543' },
            { Name: 'PhoneNumber', Value: 254749497623 }
          ]
        }
      }),
      settleCallback: async (payload) => {
        settledPayload = payload;
      },
      unlockOrder: async (orderId) => {
        unlockedOrderId = orderId;
      }
    }
  );

  assert.equal(result.status, 'SUCCESS');
  assert.equal(settledPayload.Body.stkCallback.CheckoutRequestID, 'ws_CO_17112026120000123456');
  assert.equal(unlockedOrderId, '64f1234567890abcdef22222');
});

test('sendReceiptSms formats order number, total, and tracking link and dispatches via mock SMS provider', async () => {
  mockSmsProvider.sentMessages = [];

  const text = buildOrderReceiptSmsText({
    orderNumber: 'RF-2026-000123',
    total: 1650,
    trackingUrl: '/track-order/RF-2026-000123?token=abc123xyz'
  });

  assert.match(text, /RF-2026-000123/);
  assert.match(text, /KES 1,650/);
  assert.match(text, /\/track-order\/RF-2026-000123\?token=abc123xyz/);

  const res = await sendReceiptSms({
    to: '0749 497 623',
    orderNumber: 'RF-2026-000123',
    total: 1650,
    trackingUrl: '/track-order/RF-2026-000123?token=abc123xyz',
    provider: mockSmsProvider
  });

  assert.equal(res.success, true);
  assert.equal(res.provider, 'mock');
  assert.equal(mockSmsProvider.sentMessages.length, 1);
  assert.equal(mockSmsProvider.sentMessages[0].to, '254749497623');
});
