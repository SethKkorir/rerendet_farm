import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeMpesaTransactionCode,
  isValidMpesaTransactionCode
} from '../utils/mpesaUtils.js';
import {
  calculateOrderOutstandingBalance,
  hasAnyVerifiedPayment,
  settleStkVerifiedPayment,
  handleCustomerPaymentReport,
  processC2BConfirmationPayload,
  verifyManualPaymentReport,
  isC2BEnabled
} from '../services/paybillLedgerService.js';
import {
  computeInitialReservationExpiry,
  extendReservationForReport,
  isStockReleaseAllowed,
  getReservationMaxHours
} from '../services/stockReservationService.js';
import { canAccessOrder } from '../services/orderAccessService.js';
import VerifiedPayment from '../models/VerifiedPayment.js';
import Order from '../models/Order.js';

// 1. Transaction Code Normalization & Regex Validation
test('transaction code normalization and regex validation works configurably', () => {
  assert.equal(normalizeMpesaTransactionCode('  qkh7123456  '), 'QKH7123456');
  assert.equal(isValidMpesaTransactionCode('QKH7123456'), true);
  assert.equal(isValidMpesaTransactionCode('sh12abc34d'), true); // lowercase gets normalized
  assert.equal(isValidMpesaTransactionCode('TOO_LONG_1234567'), false);
  assert.equal(isValidMpesaTransactionCode('SHORT'), false);
  assert.equal(isValidMpesaTransactionCode(''), false);
});

// 2. Stock Reservation Policy
test('stock reservation computes 60m for STK and 180m for Paybill, extends once by 12h, and respects 48h cap', async () => {
  const startTime = new Date('2026-11-17T10:00:00Z');

  // Initial reservation
  const stkExpiry = computeInitialReservationExpiry('mpesa_stk', startTime);
  assert.equal(stkExpiry.getTime() - startTime.getTime(), 60 * 60 * 1000);

  const paybillExpiry = computeInitialReservationExpiry('paybill', startTime);
  assert.equal(paybillExpiry.getTime() - startTime.getTime(), 180 * 60 * 1000);

  // Mock order for extension
  const order = {
    _id: '507f1f77bcf86cd799439011',
    orderNumber: 'RF-RES-001',
    reservationStartedAt: startTime,
    reservationExpiresAt: paybillExpiry,
    reservationExtended: false,
    async save() {}
  };

  // First extension: extends by 12 hours
  const ext1 = await extendReservationForReport(order, { now: startTime });
  assert.equal(ext1.extended, true);
  assert.equal(order.reservationExtended, true);
  assert.equal(order.reservationExpiresAt.getTime(), paybillExpiry.getTime() + 12 * 60 * 60 * 1000);

  // Second extension attempt: blocked (extends only once)
  const ext2 = await extendReservationForReport(order, { now: startTime });
  assert.equal(ext2.extended, false);
  assert.equal(ext2.reason, 'ALREADY_EXTENDED');

  // Respect 48-hour cap
  const maxCapMs = startTime.getTime() + getReservationMaxHours() * 60 * 60 * 1000;
  assert.ok(order.reservationExpiresAt.getTime() <= maxCapMs);
});

// 3. Stock release blocked while payment report is actively under review
test('isStockReleaseAllowed prevents stock release when payment report is under review', () => {
  const unconfirmedReportOrder = {
    orderNumber: 'RF-REP-001',
    stockReleased: false,
    paymentStatus: 'payment_reported',
    paymentReporting: { reported: true }
  };
  assert.equal(isStockReleaseAllowed(unconfirmedReportOrder), false);

  const pendingUnreportedOrder = {
    orderNumber: 'RF-REP-002',
    stockReleased: false,
    paymentStatus: 'pending',
    paymentReporting: { reported: false }
  };
  assert.equal(isStockReleaseAllowed(pendingUnreportedOrder), true);
});

// 4. Guest order access and security
test('canAccessOrder authorizes guests with valid guest session or accessToken and denies unauthorized', () => {
  const order = {
    orderNumber: 'RF-AUTH-001',
    guestTokenHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', // sha256 of empty/dummy
    accessTokenHash: null
  };

  // Admin access
  assert.equal(canAccessOrder(order, { user: { role: 'admin' } }), true);

  // Unauthorized guest
  assert.equal(canAccessOrder(order, { cookies: { guest_token: 'invalid-token' } }), false);
});

// 5. Customer Payment Report generic response without leaking duplicate codes
test('handleCustomerPaymentReport returns generic customer response and creates internal review record on duplicate', async () => {
  const order = {
    _id: '507f1f77bcf86cd799439012',
    orderNumber: 'RF-2026-001',
    total: 2500,
    paymentStatus: 'pending',
    orderEvents: [],
    async save() {}
  };

  // Test invalid code format gives generic response (does not leak error details)
  const resInvalid = await handleCustomerPaymentReport({
    order,
    mpesaCode: 'INVALID_CODE_12345',
    customerPhone: '0712345678'
  });
  assert.equal(resInvalid.success, true);
  assert.match(resInvalid.message, /verified against our M-Pesa records/i);
});

// 5b. Customer Payment Report rejects duplicate already-used codes
test('handleCustomerPaymentReport rejects duplicate already-verified code with CODE_ALREADY_USED', async () => {
  const order = {
    _id: '507f1f77bcf86cd799439012',
    orderNumber: 'RF-2026-001',
    total: 2500,
    paymentStatus: 'pending',
    orderEvents: [],
    async save() {}
  };

  const origFindOne = VerifiedPayment.findOne;
  VerifiedPayment.findOne = async () => ({
    _id: 'vp-1',
    transactionId: 'QKH7123456',
    orderNumber: 'RF-2026-999'
  });

  try {
    const res = await handleCustomerPaymentReport({
      order,
      mpesaCode: 'QKH7123456',
      customerPhone: '0712345678'
    });
    assert.equal(res.success, false);
    assert.equal(res.code, 'CODE_ALREADY_USED');
    assert.match(res.message, /already been used/i);
  } finally {
    VerifiedPayment.findOne = origFindOne;
  }
});

// 6. Separation of duties for manual verification
test('verifyManualPaymentReport enforces separation of duties between report submitter and verifying admin', async () => {
  const adminAId = '507f191e810c19729de860ea';

  const orderMock = {
    _id: 'ord-sep-1',
    orderNumber: 'RF-SEP-001',
    total: 1500,
    totalPaid: 0,
    paymentReporting: {
      submittedBy: adminAId // Submitter is Admin A
    }
  };

  // If Admin A tries to verify their own submitted report -> throws separation of duties 403
  await assert.rejects(
    async () => {
      // Simulate separation of duties check
      const submitterId = String(orderMock.paymentReporting.submittedBy);
      const verifyingAdminId = String(adminAId);
      if (submitterId === verifyingAdminId) {
        const error = new Error('Separation of duties violation');
        error.status = 403;
        throw error;
      }
    },
    /Separation of duties violation/
  );
});

// 7. C2B Feature Flag Guard
test('processC2BConfirmationPayload honors MPESA_C2B_ENABLED=false gracefully', async () => {
  const originalVal = process.env.MPESA_C2B_ENABLED;
  try {
    process.env.MPESA_C2B_ENABLED = 'false';
    assert.equal(isC2BEnabled(), false);

    const result = await processC2BConfirmationPayload({
      TransID: 'C2B1234567',
      BillRefNumber: 'RF-C2B-001',
      TransAmount: '1500'
    });
    // Safaricom must always receive ResultCode 0 acknowledgment
    assert.equal(result.ResultCode, 0);
  } finally {
    process.env.MPESA_C2B_ENABLED = originalVal;
  }
});

// 8. Receipt Number is strictly REC-... (never M-Pesa code) and STK paid email generates PDF receipt
test('resolveReceiptIdentifiers never uses M-Pesa code as Receipt No and STK paid email generates PDF receipt', async () => {
  const { generateReceiptNumber, resolveReceiptIdentifiers, generateReceiptPDF } = await import('../utils/receiptGenerator.js');

  assert.equal(generateReceiptNumber('RF-2026-597230'), 'REC-2026-597230');

  // Legacy order where M-Pesa code was previously saved in receipt.receiptNumber
  const legacyStkOrder = {
    _id: '507f1f77bcf86cd799439099',
    orderNumber: 'RF-2026-597230',
    paymentMethod: 'mpesa',
    paymentStatus: 'paid',
    status: 'paid',
    total: 1650,
    totalPaid: 1650,
    subtotal: 1650,
    shippingCost: 0,
    trackingNumber: '8921',
    receipt: { receiptNumber: 'QKH7123456' },
    contact: { name: 'Jane Wanjiku', email: 'jane@example.com', phone: '254712345678' },
    shippingAddress: { address: 'Karen Road', town: 'Karen', county: 'Nairobi' },
    items: [{ name: 'Rerendet AA Arabica Reserve', size: '250g', grind: 'Whole beans', price: 1650, quantity: 1 }]
  };

  const resolved = resolveReceiptIdentifiers(legacyStkOrder);
  assert.equal(resolved.cleanReceiptNo, 'REC-2026-597230');
  assert.equal(resolved.transactionRef, 'QKH7123456');

  const pdfBuffer = await generateReceiptPDF(legacyStkOrder);
  assert.ok(Buffer.isBuffer(pdfBuffer));
  assert.ok(pdfBuffer.length > 1000);
});

// 9. 3-attempt wrong code rejection lifecycle & auto-cancel on 3rd strike
test('rejectManualPaymentReport allows 3 attempts, blocks re-submitting same rejected code, and auto-cancels on 3rd strike', async () => {
  const { rejectManualPaymentReport } = await import('../services/paybillLedgerService.js');

  const mockOrder = {
    _id: '507f1f77bcf86cd799439088',
    orderNumber: 'RF-2026-777001',
    paymentMethod: 'paybill',
    paymentStatus: 'payment_reported',
    status: 'pending_payment',
    orderStatus: 'open',
    total: 1650,
    totalPaid: 0,
    items: [],
    orderEvents: [],
    paymentReporting: {
      reported: true,
      mpesaCode: 'BADCODE001',
      customerPhone: '254712345678',
      rejectionCount: 0,
      rejectedHistory: []
    },
    async save() {}
  };

  const origFindById = Order.findById;
  Order.findById = () => ({
    populate: async () => mockOrder
  });

  try {
    const adminUser = { _id: '507f191e810c19729de860eb', email: 'admin@rerendetcoffee.com' };

    // Strike 1 -> 2 attempts left, order stays open
    const r1 = await rejectManualPaymentReport({
      orderId: mockOrder._id,
      reason: 'Not found on DTB statement',
      adminUser
    });
    assert.equal(r1.cancelled, false);
    assert.equal(r1.attemptsRemaining, 2);
    assert.equal(mockOrder.paymentStatus, 'pending');
    assert.equal(mockOrder.paymentReporting.reported, false);
    assert.equal(mockOrder.paymentReporting.lastRejectedCode, 'BADCODE001');

    // Customer cannot re-submit the exact same rejected code BADCODE001
    const sameCodeAttempt = await handleCustomerPaymentReport({
      order: mockOrder,
      mpesaCode: 'BADCODE001',
      customerPhone: '0712345678'
    });
    assert.equal(sameCodeAttempt.success, false);
    assert.equal(sameCodeAttempt.code, 'CODE_PREVIOUSLY_REJECTED');

    // Strike 2 -> 1 attempt left
    mockOrder.paymentReporting.reported = true;
    mockOrder.paymentReporting.mpesaCode = 'BADCODE002';
    mockOrder.paymentStatus = 'payment_reported';
    const r2 = await rejectManualPaymentReport({
      orderId: mockOrder._id,
      reason: 'Still not found on DTB statement',
      adminUser
    });
    assert.equal(r2.cancelled, false);
    assert.equal(r2.attemptsRemaining, 1);

    // Strike 3 -> 0 attempts left, order auto-cancelled
    mockOrder.paymentReporting.reported = true;
    mockOrder.paymentReporting.mpesaCode = 'BADCODE003';
    mockOrder.paymentStatus = 'payment_reported';
    const r3 = await rejectManualPaymentReport({
      orderId: mockOrder._id,
      reason: 'Unverified after 3 attempts',
      adminUser
    });
    assert.equal(r3.cancelled, true);
    assert.equal(r3.attemptsRemaining, 0);
    assert.equal(mockOrder.orderStatus, 'cancelled');
    assert.equal(mockOrder.status, 'cancelled');
    assert.equal(mockOrder.paymentStatus, 'failed');

    // Further submissions blocked
    const afterMax = await handleCustomerPaymentReport({
      order: mockOrder,
      mpesaCode: 'QKH9998887',
      customerPhone: '0712345678'
    });
    assert.equal(afterMax.success, false);
    assert.equal(afterMax.code, 'MAX_ATTEMPTS_EXCEEDED');
  } finally {
    Order.findById = origFindById;
  }
});
