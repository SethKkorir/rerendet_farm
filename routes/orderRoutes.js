import express from 'express';
import {
  createOrder,
  getUserOrders,
  getOrderById,
  getOrders,
  updateOrderStatus,
  calculateShippingCost,
  generateOrderInvoice,
  validateCoupon,
  logAbandonedCheckout,
  getAbandonedCheckouts,
  cancelOrder,
  getCancelOrderWarning,
  getOrderAggregates,
  updateRoastStage,
  lookupOrdersByPhone,
  lookupOrderStatusByCode,
  trackOrderPublic,
  reportPayment,
  confirmDeliveryCustomer,
  downloadOrderReceipt,
  validateCart,
  streamOrderUpdates
} from '../controllers/orderController.js';
import {
  processMpesaPayment,
  getOrderStatus,
  submitManualPaymentClaim
} from '../controllers/paymentController.js';
import { optionalAuth, protect, admin } from '../middleware/authMiddleware.js';
import { checkoutLimiter, paymentLimiter, trackingLimiter, paymentReportLimiter } from '../middleware/checkoutRateLimit.js';

const router = express.Router();

// Public & guest-compatible routes (optionalAuth sets req.user or req.guest)
router.post('/validate-cart', optionalAuth, validateCart);
router.post('/shipping-cost', optionalAuth, calculateShippingCost);
router.post('/validate-coupon', optionalAuth, validateCoupon);
router.post('/abandoned', optionalAuth, logAbandonedCheckout);
router.post('/', optionalAuth, checkoutLimiter, createOrder);
router.post('/:id/pay', optionalAuth, paymentLimiter, processMpesaPayment);
router.post('/:id/claim-payment', optionalAuth, trackingLimiter, submitManualPaymentClaim);
router.get('/:id/status', optionalAuth, trackingLimiter, getOrderStatus);
router.get('/track/by-phone', optionalAuth, trackingLimiter, lookupOrdersByPhone);
router.get('/track/by-code/:code', optionalAuth, trackingLimiter, lookupOrderStatusByCode);
router.get('/track/:id/live', optionalAuth, streamOrderUpdates);
router.get('/track/:id', optionalAuth, trackingLimiter, trackOrderPublic);
router.post('/track/:id/report-payment', optionalAuth, paymentReportLimiter, reportPayment);
router.post('/track/:id/confirm-delivery', optionalAuth, confirmDeliveryCustomer);
router.post('/:id/report-payment', optionalAuth, paymentReportLimiter, reportPayment);

// Authenticated customer & admin routes
router.get('/my', protect, getUserOrders);
router.post('/:id/confirm-delivery', protect, confirmDeliveryCustomer);
router.get('/:id/cancel-warning', protect, getCancelOrderWarning);
router.post('/:id/cancel', protect, cancelOrder);
router.put('/:id/cancel', protect, cancelOrder);
router.get('/:id/receipt', optionalAuth, downloadOrderReceipt);

// Admin routes — MUST be before /:id to avoid being swallowed by the wildcard
router.get('/abandoned', protect, admin, getAbandonedCheckouts);
router.get('/reports/aggregates', protect, admin, getOrderAggregates);
router.get('/', protect, admin, getOrders);
router.put('/:id/status', protect, admin, updateOrderStatus);
router.put('/:id/roast-stage', protect, admin, updateRoastStage);

// /:id routes LAST — wildcard must not swallow named routes above
router.get('/:id', optionalAuth, trackingLimiter, getOrderById);
router.get('/:id/invoice', optionalAuth, generateOrderInvoice);

export default router;
