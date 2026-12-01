import mongoose from 'mongoose';
import VerifiedPayment from '../models/VerifiedPayment.js';
import Order from '../models/Order.js';
import MpesaCallback from '../models/MpesaCallback.js';
import PaymentTransaction from '../models/PaymentTransaction.js';
import { createAlert } from '../models/AdminAlert.js';
import { logPaymentEvent } from './paymentAuditService.js';
import {
  normalizeMpesaTransactionCode,
  isValidMpesaTransactionCode
} from '../utils/mpesaUtils.js';
import { extendReservationForReport } from './stockReservationService.js';
import { releaseOrderStock } from './orderExpiryService.js';
import { smsQueue, emailQueue } from '../queues/index.js';
import { sendReceiptSms } from './smsService.js';
import sendEmail from '../utils/sendEmail.js';
import {
  getPaymentReportReceivedCustomerEmail,
  getPaymentConfirmedWithReceiptEmail,
  getPartialPaymentReceivedCustomerEmail,
  getPaymentCodeRejectedCustomerEmail,
  getPaymentCodeMaxAttemptsCancelledEmail
} from '../utils/emailTemplates.js';
import { generateReceiptPDF, generateReceiptNumber, resolveReceiptIdentifiers } from '../utils/receiptGenerator.js';
import Settings from '../models/Settings.js';
import { broadcastOrderUpdate } from '../utils/orderEvents.js';

export const MAX_PAYMENT_CODE_ATTEMPTS = 3;

export const isC2BEnabled = () => (
  process.env.MPESA_C2B_ENABLED === 'true'
);

export const isC2BValidationEnabled = () => (
  process.env.MPESA_C2B_VALIDATION_ENABLED === 'true'
);

/**
 * Calculates current outstanding balance for an order using verified ledger entries.
 * Always calculated on backend; never accepts balance from client.
 */
export const calculateOrderOutstandingBalance = async (order) => {
  if (!order) return 0;
  const verifiedPayments = await VerifiedPayment.find({
    orderId: order._id,
    status: 'VERIFIED'
  }).select('amount');

  const totalPaid = verifiedPayments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
  const outstanding = Math.max(0, (order.total || 0) - totalPaid);
  return { totalPaid, outstanding };
};

/**
 * Checks whether an order has any verified payment in the unified ledger.
 * Used to block order amendments once any payment has been received.
 */
export const hasAnyVerifiedPayment = async (orderId) => {
  if (!orderId) return false;
  const count = await VerifiedPayment.countDocuments({
    orderId,
    status: 'VERIFIED'
  });
  return count > 0;
};

/**
 * Settle an STK payment into the unified ledger (source: 'stk').
 * Called by mpesaPaymentLifecycle in the settlement transaction.
 */
export const settleStkVerifiedPayment = async ({
  order,
  attempt,
  receiptNumber,
  amount,
  notes = 'STK Push confirmation'
}) => {
  const cleanCode = normalizeMpesaTransactionCode(receiptNumber);
  if (!cleanCode) {
    throw new Error('STK settlement requires a valid M-Pesa receipt number');
  }

  // Idempotency check: see if already in VerifiedPayment
  const existing = await VerifiedPayment.findOne({ transactionId: cleanCode });
  if (existing) {
    await logPaymentEvent({
      event: 'IDEMPOTENCY_HIT',
      orderId: order._id,
      orderNumber: order.orderNumber,
      checkoutRequestId: attempt?.checkoutRequestId,
      mpesaReceiptNumber: cleanCode,
      amount,
      notes: 'STK transaction code already exists in unified ledger.'
    });
    return existing;
  }

  // Check for overpayment against current balance
  const { outstanding } = await calculateOrderOutstandingBalance(order);
  const isOverpayment = Number(amount) > outstanding && outstanding > 0;

  const verified = await VerifiedPayment.create({
    orderId: order._id,
    orderNumber: order.orderNumber,
    source: 'stk',
    transactionId: cleanCode,
    amount: Number(amount),
    currency: 'KES',
    verifiedBy: 'safaricom_callback',
    stkAttemptId: attempt?._id || null,
    status: 'VERIFIED',
    reconciliationState: isOverpayment ? 'OVERPAYMENT_REVIEW' : 'SETTLED',
    notes,
    metadata: {
      checkoutRequestId: attempt?.checkoutRequestId,
      merchantRequestId: attempt?.merchantRequestId,
      phoneNumber: attempt?.phoneNumber || attempt?.phone
    }
  });

  if (isOverpayment) {
    await createAlert(
      'warning',
      'sla_breach',
      `Overpayment detected on Order #${order.orderNumber}. Expected balance KES ${outstanding}, received KES ${amount}. Flagged for review.`,
      { orderId: order._id, orderNumber: order.orderNumber, mpesaReceiptNumber: cleanCode }
    );
  }

  return verified;
};

/**
 * Handle incoming Safaricom C2B confirmation (POST /api/webhooks/mpesa/c2b/confirmation).
 */
export const processC2BConfirmationPayload = async (body, sourceIp = 'unknown') => {
  if (!isC2BEnabled()) {
    console.warn(`⚠️ [C2B Confirmation] Received C2B callback while MPESA_C2B_ENABLED=false. Storing raw callback only.`);
  }

  const transId = normalizeMpesaTransactionCode(body?.TransID);
  const billRefNumber = String(body?.BillRefNumber || '').trim();
  const transAmount = Number(body?.TransAmount);
  const msisdn = String(body?.MSISDN || '').trim();

  // 1. Durably record raw callback in MpesaCallback before any processing
  let callbackRecord = null;
  if (mongoose.connection?.readyState === 1) {
    try {
      callbackRecord = await MpesaCallback.create({
        callbackType: 'C2B_CONFIRMATION',
        transId: transId || null,
        payload: body,
        sourceIp,
        status: 'RECEIVED'
      });
    } catch (storeErr) {
      console.error('Failed to store C2B callback durably:', storeErr.message);
      try {
        callbackRecord = await MpesaCallback.findOne({ transId });
      } catch (_) {}
    }
  }

  if (!isC2BEnabled()) {
    return { ResultCode: 0, ResultDesc: 'Accepted' };
  }

  if (!transId || !Number.isFinite(transAmount) || transAmount <= 0) {
    if (callbackRecord) {
      callbackRecord.status = 'UNMATCHED';
      callbackRecord.lastError = 'Invalid TransID or TransAmount in C2B payload';
      await callbackRecord.save();
    }
    return { ResultCode: 0, ResultDesc: 'Accepted' };
  }

  // Idempotency check: see if this transId is already in VerifiedPayment
  const existingLedger = mongoose.connection?.readyState === 1
    ? await VerifiedPayment.findOne({ transactionId: transId })
    : null;
  if (existingLedger) {
    if (callbackRecord) {
      callbackRecord.status = 'PROCESSED';
      await callbackRecord.save();
    }
    await logPaymentEvent({
      event: 'IDEMPOTENCY_HIT',
      orderId: existingLedger.orderId,
      orderNumber: existingLedger.orderNumber,
      mpesaReceiptNumber: transId,
      amount: transAmount,
      notes: 'C2B confirmation already recorded in unified ledger.'
    });
    return { ResultCode: 0, ResultDesc: 'Accepted' };
  }

  // 2. C2B Matching rules: match using BillRefNumber
  if (!billRefNumber) {
    if (callbackRecord) {
      callbackRecord.status = 'UNMATCHED';
      callbackRecord.lastError = 'Missing BillRefNumber (account reference)';
      await callbackRecord.save();
    }
    await logPaymentEvent({
      event: 'C2B_UNMATCHED',
      mpesaReceiptNumber: transId,
      amount: transAmount,
      notes: 'C2B confirmation missing BillRefNumber.'
    });
    await createAlert('warning', 'dlq_item', `Unmatched C2B payment received without Account Reference (TransID: ${transId}, Amount: KES ${transAmount}).`, { mpesaReceiptNumber: transId });
    return { ResultCode: 0, ResultDesc: 'Accepted' };
  }

  // Find candidate orders matching BillRefNumber (case-insensitive)
  const candidateOrders = await Order.find({
    orderNumber: new RegExp(`^${billRefNumber}$`, 'i'),
    orderStatus: { $ne: 'cancelled' }
  });

  if (candidateOrders.length === 0) {
    if (callbackRecord) {
      callbackRecord.status = 'UNMATCHED';
      callbackRecord.lastError = `No order found matching BillRefNumber: ${billRefNumber}`;
      await callbackRecord.save();
    }
    await logPaymentEvent({
      event: 'C2B_UNMATCHED',
      mpesaReceiptNumber: transId,
      amount: transAmount,
      notes: `No matching order for BillRefNumber: ${billRefNumber}`
    });
    await createAlert('warning', 'dlq_item', `C2B payment received for unknown Order #${billRefNumber} (TransID: ${transId}, KES ${transAmount}).`, { mpesaReceiptNumber: transId, billRefNumber });
    return { ResultCode: 0, ResultDesc: 'Accepted' };
  }

  if (candidateOrders.length > 1) {
    if (callbackRecord) {
      callbackRecord.status = 'REVIEW';
      callbackRecord.lastError = `Multiple orders matched BillRefNumber: ${billRefNumber}`;
      await callbackRecord.save();
    }
    await logPaymentEvent({
      event: 'PAYMENT_REVIEW_REQUIRED',
      mpesaReceiptNumber: transId,
      amount: transAmount,
      notes: `Multiple orders matched BillRefNumber: ${billRefNumber} (Count: ${candidateOrders.length})`
    });
    await createAlert('critical', 'dlq_item', `Multiple orders matched C2B payment with Account Reference #${billRefNumber}. Flagged for admin review.`, { mpesaReceiptNumber: transId, billRefNumber });
    return { ResultCode: 0, ResultDesc: 'Accepted' };
  }

  const order = candidateOrders[0];
  const { outstanding } = await calculateOrderOutstandingBalance(order);

  // Check for overpayment above outstanding balance
  if (transAmount > outstanding) {
    if (callbackRecord) {
      callbackRecord.status = 'REVIEW';
      callbackRecord.lastError = `Overpayment: received KES ${transAmount}, outstanding KES ${outstanding}`;
      await callbackRecord.save();
    }
    await logPaymentEvent({
      event: 'C2B_OVERPAYMENT',
      orderId: order._id,
      orderNumber: order.orderNumber,
      mpesaReceiptNumber: transId,
      amount: transAmount,
      notes: `C2B overpayment: received KES ${transAmount}, outstanding KES ${outstanding}`
    });
    await createAlert('warning', 'sla_breach', `C2B overpayment on Order #${order.orderNumber}: received KES ${transAmount}, balance was KES ${outstanding}. Flagged for review.`, { orderId: order._id, orderNumber: order.orderNumber, mpesaReceiptNumber: transId });
    return { ResultCode: 0, ResultDesc: 'Accepted' };
  }

  // 3. Exactly one open order and valid amount: create verified C2B payment
  try {
    const verified = await VerifiedPayment.create({
      orderId: order._id,
      orderNumber: order.orderNumber,
      source: 'c2b',
      transactionId: transId,
      amount: transAmount,
      currency: 'KES',
      verifiedBy: 'safaricom_callback',
      c2bCallbackId: callbackRecord?._id || null,
      status: 'VERIFIED',
      reconciliationState: 'SETTLED',
      notes: `C2B Confirmation matched to Order #${order.orderNumber}`
    });

    const newTotalPaid = (order.totalPaid || 0) + transAmount;
    const newOutstanding = Math.max(0, order.total - newTotalPaid);
    const isFullPayment = newOutstanding <= 0;
    const officialReceiptNo =
      order.receipt?.receiptNumber && /^#?REC-/i.test(String(order.receipt.receiptNumber))
        ? String(order.receipt.receiptNumber).replace(/^#/, '').toUpperCase()
        : generateReceiptNumber(order.orderNumber);

    order.totalPaid = newTotalPaid;
    order.outstandingBalance = newOutstanding;
    order.paymentStatus = isFullPayment ? 'paid' : 'partially_paid';
    order.paymentConfirmation = {
      mpesaCode: transId,
      amountReceived: transAmount,
      confirmedAt: new Date()
    };
    if (isFullPayment) {
      order.status = 'paid';
      order.paymentVerificationStatus = 'verified';
      order.receipt = {
        receiptNumber: officialReceiptNo,
        issueDate: new Date(),
        paymentType: 'full',
        amountReceived: newTotalPaid,
        outstandingBalance: 0,
        generatedAt: new Date()
      };
    }

    order.paymentConfirmations.push({
      mpesaCode: transId,
      amountReceived: transAmount,
      confirmedAt: new Date(),
      receiptNumber: officialReceiptNo,
      notes: 'Verified via Safaricom C2B Paybill'
    });

    order.orderEvents.push({
      status: isFullPayment ? 'PAYMENT_CONFIRMED' : 'PAYMENT_PARTIAL',
      note: `C2B Paybill received KES ${transAmount} (Code: ${transId}). Outstanding balance: KES ${newOutstanding}.`
    });

    await order.save();

  // Instant real-time broadcast to customer tracking screens
  broadcastOrderUpdate(order);

    if (callbackRecord) {
      callbackRecord.status = 'PROCESSED';
      callbackRecord.processedAt = new Date();
      await callbackRecord.save();
    }

    await logPaymentEvent({
      event: isFullPayment ? 'ORDER_PAID' : 'PARTIAL_PAYMENT_VERIFIED',
      orderId: order._id,
      orderNumber: order.orderNumber,
      mpesaReceiptNumber: transId,
      amount: transAmount,
      notes: `C2B payment confirmed. Status: ${order.paymentStatus}`
    });

    // 4. Notifications (executed asynchronously, never rolls back financial transaction)
    dispatchPaymentNotifications({
      order,
      transId,
      amountReceived: transAmount,
      outstandingBalance: newOutstanding,
      isFullPayment
    }).catch(err => console.error('Error dispatching C2B notifications:', err.message));

  } catch (err) {
    if (err.code === 11000 || err.message?.includes('duplicate key')) {
      console.warn(`⚠️ [C2B] Duplicate transaction key ignored for ${transId}`);
    } else {
      console.error('Failed to create VerifiedPayment from C2B:', err.message);
    }
  }

  return { ResultCode: 0, ResultDesc: 'Accepted' };
};

/**
 * Customer Payment Report Submission.
 * Rate-limited and sanitized. Returns generic response to prevent information leakage.
 */
export const handleCustomerPaymentReport = async ({
  order,
  mpesaCode,
  customerPhone,
  notes = '',
  reqUser = null,
  sourceIp = 'unknown'
}) => {
  const cleanCode = normalizeMpesaTransactionCode(mpesaCode);
  const cleanPhone = String(customerPhone || order.shippingAddress?.phone || order.contact?.phone || '').trim();
  const cleanNotes = String(notes || '').trim();

  // Block submissions if order was cancelled or already exhausted max rejected attempts
  const priorRejections = Number(order.paymentReporting?.rejectionCount || 0);
  if (order.orderStatus === 'cancelled' || order.status === 'cancelled' || priorRejections >= MAX_PAYMENT_CODE_ATTEMPTS) {
    return {
      success: false,
      code: 'MAX_ATTEMPTS_EXCEEDED',
      message: `This order has exceeded the maximum of ${MAX_PAYMENT_CODE_ATTEMPTS} payment code verification attempts and can no longer accept manual codes.`,
      status: order.paymentStatus,
      orderNumber: order.orderNumber
    };
  }

  // Prevent re-submitting the exact same code that was already rejected on this order
  const rejectedOnThisOrder = (order.paymentReporting?.rejectedHistory || []).map(h =>
    normalizeMpesaTransactionCode(h?.mpesaCode)
  );
  if (
    cleanCode &&
    (rejectedOnThisOrder.includes(cleanCode) ||
      (order.paymentReporting?.lastRejectedCode &&
        normalizeMpesaTransactionCode(order.paymentReporting.lastRejectedCode) === cleanCode))
  ) {
    return {
      success: false,
      code: 'CODE_PREVIOUSLY_REJECTED',
      message: `M-Pesa code ${cleanCode} was already checked and not found on our bank statement. Please check your M-Pesa SMS and enter the correct code.`,
      status: order.paymentStatus,
      orderNumber: order.orderNumber
    };
  }

  // Validate format
  const isFormatValid = isValidMpesaTransactionCode(cleanCode);
  if (!isFormatValid) {
    await logPaymentEvent({
      event: 'PAYMENT_REPORTED_FORMAT_WARNING',
      orderId: order._id,
      orderNumber: order.orderNumber,
      mpesaReceiptNumber: cleanCode || 'INVALID',
      notes: `Non-standard format transaction code submitted from IP: ${sourceIp}`
    });
  }

  // Check if code was already verified on ANOTHER order
  const existingOther = await VerifiedPayment.findOne({
    transactionId: cleanCode,
    orderId: { $ne: order._id }
  }).catch(() => null);

  if (existingOther) {
    await logPaymentEvent({
      event: 'DUPLICATE_CODE_REJECTED',
      orderId: order._id,
      orderNumber: order.orderNumber,
      mpesaReceiptNumber: cleanCode,
      notes: `Rejected duplicate payment report: code ${cleanCode} was already verified on order #${existingOther.orderNumber}`
    });

    if (mongoose.connection?.readyState === 1) {
      await createAlert(
        'warning',
        'dlq_item',
        `Duplicate transaction code ${cleanCode} attempted on Order #${order.orderNumber}; code was already verified on Order #${existingOther.orderNumber}.`,
        { orderId: order._id, orderNumber: order.orderNumber, duplicateCode: cleanCode }
      ).catch(() => {});
    }

    return {
      success: false,
      code: 'CODE_ALREADY_USED',
      message: 'This M-Pesa transaction code has already been used. Please check your M-Pesa confirmation SMS and enter the correct code.',
      status: order.paymentStatus,
      orderNumber: order.orderNumber
    };
  }

  // Check if code is currently pending verification on ANOTHER active order
  const existingPending = await Order.findOne({
    _id: { $ne: order._id },
    'paymentReporting.mpesaCode': cleanCode,
    paymentStatus: { $in: ['payment_reported', 'partially_paid'] },
    orderStatus: { $nin: ['cancelled'] }
  }).catch(() => null);

  if (existingPending) {
    await logPaymentEvent({
      event: 'DUPLICATE_CODE_REJECTED',
      orderId: order._id,
      orderNumber: order.orderNumber,
      mpesaReceiptNumber: cleanCode,
      notes: `Rejected duplicate payment report: code ${cleanCode} is already pending verification on order #${existingPending.orderNumber}`
    });

    return {
      success: false,
      code: 'CODE_ALREADY_USED',
      message: 'This M-Pesa transaction code is already awaiting verification for another order. Please check your confirmation SMS and enter the correct code.',
      status: order.paymentStatus,
      orderNumber: order.orderNumber
    };
  }

  // Check if code was already verified on THIS order
  const existingThisOrder = await VerifiedPayment.findOne({
    transactionId: cleanCode,
    orderId: order._id
  }).catch(() => null);

  if (existingThisOrder) {
    order.paymentReporting = {
      reported: true,
      reportedAt: new Date(),
      mpesaCode: cleanCode,
      customerPhone: cleanPhone,
      notes: cleanNotes,
      reportedCount: (order.paymentReporting?.reportedCount || 0) + 1
    };
    await order.save();

  // Instant real-time broadcast to customer tracking screens
  broadcastOrderUpdate(order);

    return {
      success: true,
      message: 'Your payment for this order has already been verified and confirmed.',
      status: order.paymentStatus,
      orderNumber: order.orderNumber
    };
  }

  // Bi-directional check: did a C2B callback with this transaction ID arrive prior to customer report?
  const existingC2BCallback = mongoose.connection?.readyState === 1
    ? await MpesaCallback.findOne({
        transId: cleanCode,
        callbackType: 'C2B_CONFIRMATION',
        status: { $in: ['RECEIVED', 'UNMATCHED'] }
      })
    : null;

  if (existingC2BCallback) {
    console.log(`🔗 [Payment Report] Linking report with existing C2B callback for code ${cleanCode}`);
    const amount = Number(existingC2BCallback.payload?.TransAmount);
    const { outstanding } = await calculateOrderOutstandingBalance(order);

    if (amount <= outstanding) {
      await VerifiedPayment.create({
        orderId: order._id,
        orderNumber: order.orderNumber,
        source: 'c2b',
        transactionId: cleanCode,
        amount,
        currency: 'KES',
        verifiedBy: 'safaricom_callback',
        c2bCallbackId: existingC2BCallback._id,
        status: 'VERIFIED',
        reconciliationState: 'SETTLED',
        notes: `C2B confirmation matched via customer payment report.`
      });

      const newTotalPaid = (order.totalPaid || 0) + amount;
      const newOutstanding = Math.max(0, order.total - newTotalPaid);
      const isFull = newOutstanding <= 0;
      const officialReceiptNo =
        order.receipt?.receiptNumber && /^#?REC-/i.test(String(order.receipt.receiptNumber))
          ? String(order.receipt.receiptNumber).replace(/^#/, '').toUpperCase()
          : generateReceiptNumber(order.orderNumber);

      order.totalPaid = newTotalPaid;
      order.outstandingBalance = newOutstanding;
      order.paymentStatus = isFull ? 'paid' : 'partially_paid';
      order.paymentConfirmation = {
        mpesaCode: cleanCode,
        amountReceived: amount,
        confirmedAt: new Date()
      };
      if (isFull) {
        order.status = 'paid';
        order.paymentVerificationStatus = 'verified';
        order.receipt = {
          receiptNumber: officialReceiptNo,
          issueDate: new Date(),
          paymentType: 'full',
          amountReceived: newTotalPaid,
          outstandingBalance: 0,
          generatedAt: new Date()
        };
      }

      order.paymentReporting = {
        reported: true,
        reportedAt: new Date(),
        mpesaCode: cleanCode,
        customerPhone: cleanPhone,
        notes: cleanNotes,
        reportedCount: (order.paymentReporting?.reportedCount || 0) + 1
      };

      await order.save();

  // Instant real-time broadcast to customer tracking screens
  broadcastOrderUpdate(order);

      existingC2BCallback.status = 'PROCESSED';
      existingC2BCallback.processedAt = new Date();
      await existingC2BCallback.save();

      dispatchPaymentNotifications({
        order,
        transId: cleanCode,
        amountReceived: amount,
        outstandingBalance: newOutstanding,
        isFullPayment: isFull
      }).catch(err => console.error('Error in C2B report notifications:', err.message));

      return {
        success: true,
        message: isFull ? 'Payment confirmed and verified successfully!' : `Partial payment of KES ${amount} verified. Remaining balance: KES ${newOutstanding}.`,
        status: order.paymentStatus,
        orderNumber: order.orderNumber
      };
    }
  }

  // Normal path: record customer report for manual admin verification (preserving prior rejection history/count)
  const prevCount = order.paymentReporting?.reportedCount || 0;
  // If an admin/owner happens to be testing the public tracking page, don't flag the report as submitted by admin
  const isReqAdmin = reqUser && (['admin', 'super-admin', 'super_admin', 'owner'].includes(reqUser.role) || reqUser.isAdmin === true);
  order.paymentReporting = {
    ...(order.paymentReporting?.toObject ? order.paymentReporting.toObject() : (order.paymentReporting || {})),
    reported: true,
    reportedAt: new Date(),
    mpesaCode: cleanCode,
    customerPhone: cleanPhone,
    notes: cleanNotes,
    reportedCount: prevCount + 1,
    submittedBy: (reqUser && !isReqAdmin) ? reqUser._id : null,
    lastRejectedCode: null,
    lastRejectionReason: null
  };

  if (order.paymentStatus !== 'paid') {
    order.paymentStatus = (order.totalPaid || 0) > 0 ? 'partially_paid' : 'payment_reported';
  }

  // Extend stock reservation once by 12 hours (max 48h cap)
  await extendReservationForReport(order, {
    notes: `Customer reported M-Pesa payment code: ${cleanCode}`
  });

  order.orderEvents.push({
    status: 'PAYMENT_REPORTED',
    note: `Customer reported payment (Code: ${cleanCode}, Phone: ${cleanPhone || 'N/A'}). Awaiting admin statement verification.`
  });

  await order.save();

  // Instant real-time broadcast to customer tracking screens
  broadcastOrderUpdate(order);

  await logPaymentEvent({
    event: 'PAYMENT_REPORTED',
    orderId: order._id,
    orderNumber: order.orderNumber,
    mpesaReceiptNumber: cleanCode,
    notes: `Customer reported code ${cleanCode}. Awaiting admin verification.`
  });

  // Notifications: SMS and Email acknowledgement
  try {
    const rawCustomerPhone = cleanPhone || order.shippingAddress?.phone || order.contact?.phone;
    if (rawCustomerPhone) {
      sendReceiptSms({
        orderNumber: order.orderNumber,
        phone: rawCustomerPhone,
        receiptNumber: cleanCode,
        amount: order.total
      }).catch(err => console.error('Failed to send payment report SMS:', err.message));
    }

    const customerEmail = order.shippingAddress?.email || order.user?.email || order.contact?.email;
    const customerName = order.contact?.name ||
      order.shippingAddress?.name ||
      order.shippingAddress?.firstName ||
      order.user?.firstName ||
      'Valued Customer';
    if (customerEmail) {
      let logoUrl;
      try {
        const settings = await Settings.getSettings();
        logoUrl = settings?.store?.logo;
      } catch (_) {}

      const emailHtml = getPaymentReportReceivedCustomerEmail(
        customerName,
        order.orderNumber,
        cleanCode,
        logoUrl,
        order._id
      );

      sendEmail({
        to: customerEmail,
        subject: `Order #${order.orderNumber} Confirmed — Awaiting Payment Verification`,
        html: emailHtml
      }).catch(err => console.error('Failed to send payment report customer email:', err.message));
    }
  } catch (notifErr) {
    console.error('Error dispatching payment report acknowledgements:', notifErr.message);
  }

  return {
    success: true,
    message: 'Your payment report has been received and is being verified against our M-Pesa records.',
    status: order.paymentStatus,
    orderNumber: order.orderNumber
  };
};

/**
 * Admin Manual Payment Verification.
 * Enforces payments:verify permission and separation of duties.
 */
export const verifyManualPaymentReport = async ({
  orderId,
  cleanCode,
  amountReceived,
  adminUser,
  notes = ''
}) => {
  if (!adminUser) {
    const error = new Error('Authentication required for payment verification.');
    error.status = 401;
    throw error;
  }

  const order = await Order.findById(orderId);
  if (!order) {
    const error = new Error('Order not found.');
    error.status = 404;
    throw error;
  }

  // Separation of duties: in multi-operator enterprise setups, verifying staff cannot verify their own reports.
  // Store administrators, owners, and single-operator environments can verify reports without blocking self-audits.
  const isPrivilegedAdmin = adminUser && (
    ['super-admin', 'super_admin', 'owner', 'admin'].includes(adminUser.role) ||
    adminUser.isAdmin === true
  );
  const enforceSeparation = process.env.ENFORCE_SEPARATION_OF_DUTIES === 'true';

  const submitterId = order.paymentReporting?.submittedBy ? String(order.paymentReporting.submittedBy) : null;
  const adminIdStr = String(adminUser._id || adminUser.id || '');
  if (enforceSeparation && !isPrivilegedAdmin && submitterId && submitterId === adminIdStr) {
    const error = new Error('Separation of duties violation: The administrator verifying a payment report cannot be the account that submitted or edited it.');
    error.status = 403;
    throw error;
  }

  const normalizedCode = normalizeMpesaTransactionCode(cleanCode);
  if (!normalizedCode) {
    const error = new Error('A valid M-Pesa transaction code is required.');
    error.status = 400;
    throw error;
  }

  const parsedAmount = Number(amountReceived);
  if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
    const error = new Error('Amount received must be a positive number.');
    error.status = 400;
    throw error;
  }

  // Unique index duplicate check across all sources
  const existingLedger = await VerifiedPayment.findOne({ transactionId: normalizedCode });
  if (existingLedger) {
    const error = new Error(`M-Pesa transaction code ${normalizedCode} has already been verified for order #${existingLedger.orderNumber}.`);
    error.status = 409;
    throw error;
  }

  const { outstanding } = await calculateOrderOutstandingBalance(order);
  const isOverpayment = parsedAmount > outstanding;

  // Insert into VerifiedPayment ledger
  const verified = await VerifiedPayment.create({
    orderId: order._id,
    orderNumber: order.orderNumber,
    source: 'manual',
    transactionId: normalizedCode,
    amount: parsedAmount,
    currency: 'KES',
    verifiedBy: adminUser._id,
    status: 'VERIFIED',
    reconciliationState: isOverpayment ? 'OVERPAYMENT_REVIEW' : 'SETTLED',
    notes: notes || `Manually verified by admin ${adminUser.email || adminUser._id}`
  });

  const newTotalPaid = (order.totalPaid || 0) + parsedAmount;
  const newOutstanding = Math.max(0, order.total - newTotalPaid);
  const isFullPayment = newOutstanding <= 0;
  const officialReceiptNo =
    order.receipt?.receiptNumber && /^#?REC-/i.test(String(order.receipt.receiptNumber))
      ? String(order.receipt.receiptNumber).replace(/^#/, '').toUpperCase()
      : generateReceiptNumber(order.orderNumber);

  order.totalPaid = newTotalPaid;
  order.outstandingBalance = newOutstanding;
  order.paymentStatus = isFullPayment ? 'paid' : 'partially_paid';
  order.paymentConfirmation = {
    mpesaCode: normalizedCode,
    amountReceived: parsedAmount,
    confirmedBy: adminUser._id,
    confirmedAt: new Date()
  };
  if (isFullPayment) {
    order.status = 'paid';
    order.paymentVerificationStatus = 'verified';
    if (order.paymentReporting) {
      order.paymentReporting.reported = false;
    }
    order.receipt = {
      receiptNumber: officialReceiptNo,
      issueDate: new Date(),
      paymentType: 'full',
      amountReceived: newTotalPaid,
      outstandingBalance: 0,
      generatedAt: new Date()
    };
  } else {
    // 24-hour grace window on partial payment
    const twentyFourHoursFromNow = new Date(Date.now() + 24 * 60 * 60 * 1000);
    order.paymentExpiresAt = twentyFourHoursFromNow;
    order.paymentGraceExpiresAt = twentyFourHoursFromNow;
    if (order.paymentReporting) {
      order.paymentReporting.reported = false;
      order.paymentReporting.mpesaCode = '';
    }
  }

  order.paymentConfirmations.push({
    mpesaCode: normalizedCode,
    amountReceived: parsedAmount,
    confirmedBy: adminUser._id,
    confirmedAt: new Date(),
    receiptNumber: officialReceiptNo,
    notes: notes || 'Manual verification'
  });

  order.orderEvents.push({
    status: isFullPayment ? 'PAYMENT_CONFIRMED' : 'PAYMENT_PARTIAL',
    note: `Admin ${adminUser.email || 'Admin'} verified KES ${parsedAmount} (Code: ${normalizedCode}). Total paid: KES ${newTotalPaid}/${order.total}. Outstanding: KES ${newOutstanding}.`,
    user: adminUser._id
  });

  await order.save();

  // Instant real-time broadcast to customer tracking screens
  broadcastOrderUpdate(order);

  await logPaymentEvent({
    event: 'PAYMENT_VERIFIED_MANUAL',
    orderId: order._id,
    orderNumber: order.orderNumber,
    mpesaReceiptNumber: normalizedCode,
    amount: parsedAmount,
    notes: `Verified by admin ${adminUser.email || adminUser._id}. Status: ${order.paymentStatus}`
  });

  // Async notifications
  dispatchPaymentNotifications({
    order,
    transId: normalizedCode,
    amountReceived: parsedAmount,
    outstandingBalance: newOutstanding,
    isFullPayment
  }).catch(err => console.error('Error dispatching manual verification notifications:', err.message));

  return {
    success: true,
    message: isFullPayment ? 'Payment confirmed and order marked as paid.' : `Partial payment of KES ${parsedAmount} verified. Remaining balance: KES ${newOutstanding}.`,
    verified,
    order
  };
};

/**
 * Reject an unverified Paybill M-Pesa transaction code reported by the customer.
 * - Grants up to MAX_PAYMENT_CODE_ATTEMPTS (3) attempts.
 * - On attempts 1 & 2: reverts order to 'pending' with a 2h window, clears blocking claim attempts so STK Push works, broadcasts SSE, and sends Email ONLY (no SMS).
 * - On attempt 3 (or if cancelImmediately = true): cancels the order, releases reserved stock idempotently, broadcasts SSE, and sends cancellation Email ONLY.
 */
export const rejectManualPaymentReport = async ({
  orderId,
  reason = '',
  cancelImmediately = false,
  adminUser
}) => {
  if (!adminUser || (!adminUser._id && !adminUser.id)) {
    const error = new Error('Admin user context is required.');
    error.status = 403;
    throw error;
  }

  const order = await Order.findById(orderId).populate('user', 'firstName lastName email phone');
  if (!order) {
    const error = new Error('Order not found.');
    error.status = 404;
    throw error;
  }

  if (order.paymentStatus === 'paid') {
    const error = new Error('Cannot reject payment code on an order that is already verified as paid.');
    error.status = 409;
    throw error;
  }

  if (order.orderStatus === 'cancelled' || order.status === 'cancelled') {
    const error = new Error('This order is already cancelled.');
    error.status = 409;
    throw error;
  }

  const now = new Date();
  const rejectedCode = normalizeMpesaTransactionCode(order.paymentReporting?.mpesaCode) || 'UNSPECIFIED';
  const cleanReason =
    String(reason || '').trim() ||
    'Transaction code not found on our DTB Paybill statement — please check your M-Pesa SMS for typos.';

  const prevRejections = Number(order.paymentReporting?.rejectionCount || 0);
  const nextRejectionCount = prevRejections + 1;
  const shouldCancel = Boolean(cancelImmediately || nextRejectionCount >= MAX_PAYMENT_CODE_ATTEMPTS);
  const attemptsRemaining = shouldCancel ? 0 : Math.max(0, MAX_PAYMENT_CODE_ATTEMPTS - nextRejectionCount);

  const prevHistory = Array.isArray(order.paymentReporting?.rejectedHistory)
    ? order.paymentReporting.rejectedHistory
    : [];

  order.paymentReporting = {
    ...(order.paymentReporting?.toObject ? order.paymentReporting.toObject() : (order.paymentReporting || {})),
    reported: false,
    mpesaCode: '',
    rejectionCount: nextRejectionCount,
    lastRejectedCode: rejectedCode,
    lastRejectionReason: cleanReason,
    rejectedAt: now,
    rejectedHistory: [
      ...prevHistory,
      {
        mpesaCode: rejectedCode,
        reason: cleanReason,
        rejectedBy: adminUser._id || adminUser.id,
        rejectedAt: now
      }
    ]
  };

  // Clear any RECONCILIATION_REQUIRED manual-claim PaymentTransaction so customer can immediately pay via STK Push if desired
  if (mongoose.connection?.readyState === 1) {
    await PaymentTransaction.updateMany(
      {
        order: order._id,
        provider: 'MPESA',
        status: 'RECONCILIATION_REQUIRED'
      },
      {
        $set: {
          status: 'FAILED',
          isActive: false,
          reconciliationState: 'REJECTED',
          reconciliationNote: `Payment code ${rejectedCode} rejected by admin: ${cleanReason}`
        }
      }
    ).catch(() => {});
  }

  if (shouldCancel) {
    order.status = 'cancelled';
    order.orderStatus = 'cancelled';
    order.paymentStatus = 'failed';
    order.cancellationReason = cancelImmediately
      ? `Cancelled by admin — invalid M-Pesa code (${rejectedCode}): ${cleanReason}`
      : `Cancelled automatically after ${MAX_PAYMENT_CODE_ATTEMPTS} unverified M-Pesa code attempts (last code: ${rejectedCode}).`;

    if (!order.stockReleased && mongoose.connection?.readyState === 1) {
      await releaseOrderStock(order.items);
      order.stockReleased = true;
    }

    order.orderEvents.push({
      status: 'CANCELLED',
      note: order.cancellationReason,
      user: adminUser._id || adminUser.id,
      timestamp: now
    });
  } else {
    order.paymentStatus = (order.totalPaid || 0) > 0 ? 'partially_paid' : 'pending';
    order.paymentVerificationStatus = 'unverified';

    // Replace the 12h verification lock with a clean 2-hour window to submit the right code or pay via STK Push
    const twoHoursFromNow = new Date(now.getTime() + 2 * 60 * 60 * 1000);
    order.paymentExpiresAt = twoHoursFromNow;
    order.paymentGraceExpiresAt = twoHoursFromNow;

    order.orderEvents.push({
      status: 'PAYMENT_CODE_REJECTED',
      note: `M-Pesa code ${rejectedCode} rejected by admin ${adminUser.email || ''} (Attempt ${nextRejectionCount}/${MAX_PAYMENT_CODE_ATTEMPTS}, ${attemptsRemaining} remaining): ${cleanReason}`,
      user: adminUser._id || adminUser.id,
      timestamp: now
    });
  }

  await order.save();

  // Instant real-time SSE broadcast to customer tracking screen
  broadcastOrderUpdate(order);

  await logPaymentEvent({
    event: shouldCancel ? 'PAYMENT_REJECTED_ORDER_CANCELLED' : 'PAYMENT_CODE_REJECTED',
    orderId: order._id,
    orderNumber: order.orderNumber,
    mpesaReceiptNumber: rejectedCode,
    notes: `Attempt ${nextRejectionCount}/${MAX_PAYMENT_CODE_ATTEMPTS}. Reason: ${cleanReason}`
  });

  // Email-only customer notification (strictly NO automated SMS)
  const customerEmail = order.contact?.email || order.shippingAddress?.email || order.user?.email;
  const customerName =
    order.contact?.name ||
    order.shippingAddress?.name ||
    order.shippingAddress?.firstName ||
    order.user?.firstName ||
    'Valued Customer';

  if (customerEmail) {
    (async () => {
      try {
        let logoUrl;
        if (mongoose.connection?.readyState === 1) {
          try {
            const settings = await Settings.getSettings();
            logoUrl = settings?.store?.logo;
          } catch (_) {}
        }

        const emailHtml = shouldCancel
          ? getPaymentCodeMaxAttemptsCancelledEmail({
              name: customerName,
              orderNumber: order.orderNumber,
              rejectedCode,
              reason: cleanReason,
              logoUrl
            })
          : getPaymentCodeRejectedCustomerEmail({
              name: customerName,
              orderNumber: order.orderNumber,
              rejectedCode,
              reason: cleanReason,
              attemptsRemaining,
              logoUrl
            });

        const subject = shouldCancel
          ? `Order #${order.orderNumber} Cancelled — Payment Not Verified`
          : `Action Required — Order #${order.orderNumber} Payment Code Not Verified`;

        await sendEmail({
          to: customerEmail,
          subject,
          html: emailHtml
        });
      } catch (emailErr) {
        console.error('Failed to send payment rejection email:', emailErr.message);
      }
    })();
  }

  return {
    success: true,
    cancelled: shouldCancel,
    rejectionCount: nextRejectionCount,
    attemptsRemaining,
    rejectedCode,
    message: shouldCancel
      ? `Code ${rejectedCode} rejected and Order #${order.orderNumber} cancelled (reserved stock released).`
      : `Code ${rejectedCode} rejected. Customer emailed (${attemptsRemaining} ${attemptsRemaining === 1 ? 'attempt' : 'attempts'} remaining).`,
    order
  };
};

/**
 * Helper to dispatch customer notifications (SMS + Email) without blocking or rolling back payment.
 */
const dispatchPaymentNotifications = async ({
  order,
  transId,
  amountReceived,
  outstandingBalance,
  isFullPayment
}) => {
  const customerPhone = order.contact?.phone || order.shippingAddress?.phone;
  const customerEmail = order.contact?.email || order.shippingAddress?.email || order.user?.email;
  const customerName = order.contact?.name ||
    order.shippingAddress?.name ||
    order.shippingAddress?.firstName ||
    order.user?.firstName ||
    'Valued Customer';

  // 1. SMS Notification
  if (customerPhone) {
    try {
      await sendReceiptSms({
        orderNumber: order.orderNumber,
        phone: customerPhone,
        receiptNumber: transId,
        amount: amountReceived
      });
    } catch (smsErr) {
      console.error('Failed to send payment SMS:', smsErr.message);
    }
  }

  // 2. Email Notification
  if (customerEmail) {
    try {
      let logoUrl;
      try {
        const settings = await Settings.getSettings();
        logoUrl = settings?.store?.logo;
      } catch (_) {}

      if (isFullPayment) {
        const { cleanReceiptNo } = resolveReceiptIdentifiers(order);
        const pdfBuffer = await generateReceiptPDF(order);
        const emailHtml = getPaymentConfirmedWithReceiptEmail(
          customerName,
          order.orderNumber,
          cleanReceiptNo,
          order.totalPaid || order.total,
          logoUrl,
          order._id.toString(),
          order.trackingNumber,
          order.items || [],
          order.shippingCost ?? order.deliveryFee ?? 0,
          order.subtotal ?? order.itemsTotal ?? 0,
          order.discountAmount ?? order.discount ?? 0,
          transId
        );

        await sendEmail({
          to: customerEmail,
          subject: `Payment Verified & Order Confirmed - Order #${order.orderNumber} - Rerendet Coffee`,
          html: emailHtml,
          attachments: [
            {
              filename: `Rerendet-Receipt-${cleanReceiptNo}.pdf`,
              content: pdfBuffer,
              contentType: 'application/pdf'
            }
          ]
        });
      } else {
        const emailHtml = getPartialPaymentReceivedCustomerEmail(
          customerName,
          order.orderNumber,
          transId,
          amountReceived,
          outstandingBalance,
          logoUrl,
          order._id.toString(),
          order.trackingNumber
        );

        await sendEmail({
          to: customerEmail,
          subject: `Partial Payment Received - Order #${order.orderNumber} (KES ${outstandingBalance} balance)`,
          html: emailHtml
        });
      }
    } catch (emailErr) {
      console.error('Failed to send payment confirmation email:', emailErr.message);
    }
  }
};
