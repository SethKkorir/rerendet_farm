import Order from '../models/Order.js';
import { createAlert } from '../models/AdminAlert.js';
import { logPaymentEvent } from './paymentAuditService.js';

export const getReservationInitialMinutes = () => (
  parseInt(process.env.RESERVATION_INITIAL_MINUTES, 10) || 60
);

export const getReservationPaybillMinutes = () => (
  parseInt(process.env.RESERVATION_PAYBILL_MINUTES, 10) || 180
);

export const getReportReviewExtensionHours = () => (
  parseInt(process.env.REPORT_REVIEW_EXTENSION_HOURS, 10) || 12
);

export const getReservationMaxHours = () => (
  parseInt(process.env.RESERVATION_MAX_HOURS, 10) || 48
);

export const getReportReviewSlaHours = () => (
  parseInt(process.env.REPORT_REVIEW_SLA_HOURS, 10) || 4
);

export const computeInitialReservationExpiry = (paymentMethod = 'paybill', startTime = new Date()) => {
  const startMs = new Date(startTime).getTime();
  const isPaybill = /^(paybill)$/i.test(String(paymentMethod || ''));
  const minutes = isPaybill ? getReservationPaybillMinutes() : getReservationInitialMinutes();
  return new Date(startMs + minutes * 60 * 1000);
};

export const extendReservationForReport = async (order, { now = new Date(), notes = '' } = {}) => {
  if (!order) return { extended: false, reason: 'NO_ORDER' };

  if (order.reservationExtended) {
    return { extended: false, reason: 'ALREADY_EXTENDED', expiresAt: order.reservationExpiresAt };
  }

  const startMs = order.reservationStartedAt
    ? new Date(order.reservationStartedAt).getTime()
    : (order.createdAt ? new Date(order.createdAt).getTime() : now.getTime());

  const maxCapMs = startMs + getReservationMaxHours() * 60 * 60 * 1000;
  const currentExpiryMs = order.reservationExpiresAt
    ? new Date(order.reservationExpiresAt).getTime()
    : now.getTime();

  const extensionMs = getReportReviewExtensionHours() * 60 * 60 * 1000;
  const targetExpiryMs = Math.min(currentExpiryMs + extensionMs, maxCapMs);

  if (targetExpiryMs <= currentExpiryMs && currentExpiryMs >= maxCapMs) {
    return { extended: false, reason: 'MAX_CAP_REACHED', expiresAt: order.reservationExpiresAt };
  }

  order.reservationExpiresAt = new Date(targetExpiryMs);
  order.paymentExpiresAt = order.reservationExpiresAt;
  order.paymentGraceExpiresAt = order.reservationExpiresAt;
  order.expiresAt = order.reservationExpiresAt;
  order.reservationExtended = true;
  order.reservationExtendedAt = now;

  await order.save();

  await logPaymentEvent({
    event: 'RESERVATION_EXTENDED',
    orderId: order._id,
    orderNumber: order.orderNumber,
    notes: notes || `Extended by ${getReportReviewExtensionHours()}h until ${order.reservationExpiresAt.toISOString()}`
  });

  return { extended: true, expiresAt: order.reservationExpiresAt };
};

export const checkReservationSlaAndCapAlerts = async (now = new Date()) => {
  const nowMs = now.getTime();
  const slaBreachThreshold = new Date(nowMs - getReportReviewSlaHours() * 60 * 60 * 1000);

  // 1. Check for 4h SLA breaches on pending reports
  const slaCandidates = await Order.find({
    paymentStatus: 'payment_reported',
    'paymentReporting.reportedAt': { $lte: slaBreachThreshold },
    slaBreachAlerted: { $ne: true }
  });

  for (const ord of slaCandidates) {
    ord.slaBreachAlerted = true;
    await ord.save();

    await createAlert(
      'warning',
      'sla_breach',
      `Payment report for Order #${ord.orderNumber} has been pending for over ${getReportReviewSlaHours()} hours without admin verification.`,
      { orderId: ord._id, orderNumber: ord.orderNumber }
    );

    await logPaymentEvent({
      event: 'SLA_BREACH_ALERTED',
      orderId: ord._id,
      orderNumber: ord.orderNumber,
      notes: `Report pending > ${getReportReviewSlaHours()}h without resolution.`
    });
  }

  // 2. Alert before the 48-hour reservation cap is reached (within 30 mins)
  const capAlertWindow = new Date(nowMs + 30 * 60 * 1000);
  const capCandidates = await Order.find({
    paymentStatus: 'payment_reported',
    reservationExpiresAt: { $lte: capAlertWindow },
    capAlerted: { $ne: true }
  });

  for (const ord of capCandidates) {
    ord.capAlerted = true;
    await ord.save();

    await createAlert(
      'critical',
      'sla_breach',
      `Order #${ord.orderNumber} reservation cap of ${getReservationMaxHours()}h is expiring soon. Admin must verify or make explicit cancellation decision.`,
      { orderId: ord._id, orderNumber: ord.orderNumber }
    );
  }

  return {
    slaAlertedCount: slaCandidates.length,
    capAlertedCount: capCandidates.length
  };
};

/**
 * Returns whether stock may be released for an order.
 * Stock MUST NOT be released while an order is under active payment review.
 */
export const isStockReleaseAllowed = (order) => {
  if (!order) return false;
  if (order.stockReleased) return false;
  // Under active customer payment review -> stock CANNOT be released
  if (order.paymentStatus === 'payment_reported' || order.paymentReporting?.reported === true) {
    return false;
  }
  return true;
};
