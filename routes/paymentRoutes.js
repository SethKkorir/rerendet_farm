import express from 'express';
import {
  processCardPayment,
  processMpesaPayment,
  checkMpesaPaymentStatus,
  checkMpesaPaymentById,
  checkMpesaPaymentByIdempotencyKey,
  createPayPalOrder,
  capturePayPalOrder
} from '../controllers/paymentController.js';
import { optionalAuth, protect } from '../middleware/authMiddleware.js';
import { paymentLimiter } from '../middleware/checkoutRateLimit.js';

const router = express.Router();

// M-Pesa STK push & polling routes support both guest and logged-in buyers via optionalAuth
router.post('/mpesa/stk', optionalAuth, paymentLimiter, processMpesaPayment);
router.post('/mpesa/stk-push', optionalAuth, paymentLimiter, processMpesaPayment);
router.get('/mpesa/attempt/:requestIdempotencyKey', optionalAuth, checkMpesaPaymentByIdempotencyKey);
router.get('/mpesa/status/:checkoutRequestId', optionalAuth, checkMpesaPaymentStatus);
router.get('/:paymentId/status', optionalAuth, checkMpesaPaymentById);

// Other payment methods keep protect
router.post('/card', protect, processCardPayment);
router.post('/paypal/create-order', protect, createPayPalOrder);
router.post('/paypal/capture-order', protect, capturePayPalOrder);

export default router;
