import asyncHandler from 'express-async-handler';
import Stripe from 'stripe';
import Order from '../models/Order.js';
import PaymentTransaction from '../models/PaymentTransaction.js';
import { emailQueue } from '../queues/index.js';
import { processMpesaCallbackPayload } from '../services/mpesaPaymentLifecycle.js';
import {
  processC2BConfirmationPayload,
  isC2BValidationEnabled
} from '../services/paybillLedgerService.js';
import MpesaCallback from '../models/MpesaCallback.js';

export const processWebhookPayload = async (body, sourceIp = 'unknown') => (
  processMpesaCallbackPayload(body, sourceIp)
);

// @desc    Handle M-Pesa STK Push callback
// @route   POST /api/webhooks/mpesa
// @access  Public — IP allowlist is applied by webhookRoutes
export const handleMpesaWebhook = asyncHandler(async (req, res) => {
  const sourceIp = req.ip || req.socket?.remoteAddress || 'unknown';

  try {
    const result = await processMpesaCallbackPayload(req.body, sourceIp);
    return res.status(200).json(result);
  } catch (error) {
    console.error('M-Pesa callback was not durably processed:', error.message);
    return res.status(503).json({
      ResultCode: 1,
      ResultDesc: 'Callback could not be stored. Safaricom may retry.'
    });
  }
});

// @desc    Handle M-Pesa C2B Confirmation callback
// @route   POST /api/webhooks/mpesa/c2b/confirmation
// @access  Public — IP allowlist is applied by webhookRoutes
export const handleMpesaC2BConfirmation = asyncHandler(async (req, res) => {
  const sourceIp = req.ip || req.socket?.remoteAddress || 'unknown';

  try {
    const result = await processC2BConfirmationPayload(req.body, sourceIp);
    return res.status(200).json(result);
  } catch (error) {
    console.error('C2B confirmation was not processed cleanly:', error.message);
    return res.status(200).json({
      ResultCode: 0,
      ResultDesc: 'Accepted'
    });
  }
});

// @desc    Handle M-Pesa C2B Validation callback
// @route   POST /api/webhooks/mpesa/c2b/validation
// @access  Public — IP allowlist is applied by webhookRoutes
export const handleMpesaC2BValidation = asyncHandler(async (req, res) => {
  const sourceIp = req.ip || req.socket?.remoteAddress || 'unknown';

  // Store raw validation payload for auditing
  try {
    await MpesaCallback.create({
      callbackType: 'C2B_VALIDATION',
      transId: req.body?.TransID || null,
      payload: req.body,
      sourceIp,
      status: 'PROCESSED'
    });
  } catch (_) {}

  // Never reject customer transactions through an unconfigured validation endpoint
  if (!isC2BValidationEnabled()) {
    return res.status(200).json({
      ResultCode: 0,
      ResultDesc: 'Accepted'
    });
  }

  // If validation is enabled, check account reference
  const billRefNumber = String(req.body?.BillRefNumber || '').trim();
  if (!billRefNumber) {
    return res.status(200).json({
      ResultCode: 'C2B00012',
      ResultDesc: 'Invalid Account Reference'
    });
  }

  return res.status(200).json({
    ResultCode: 0,
    ResultDesc: 'Accepted'
  });
});

// @desc    Handle Stripe Webhook
// @route   POST /api/webhooks/stripe
// @access  Public
export const handleStripeWebhook = asyncHandler(async (req, res) => {
  const sig = req.headers['stripe-signature'];
  const endpointSecret = process.env.STRIPE_WEBHOOK_SECRET;

  if (!sig) {
    console.error('Stripe webhook signature header missing.');
    return res.status(400).send('Webhook Error: Stripe signature header missing');
  }

  if (!endpointSecret || !process.env.STRIPE_SECRET_KEY) {
    console.error('Stripe webhook credentials are not configured.');
    return res.status(500).send('Server Configuration Error');
  }

  let event;
  try {
    const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
    event = stripe.webhooks.constructEvent(req.body, sig, endpointSecret);
  } catch (error) {
    console.error(`Stripe webhook signature verification failed: ${error.message}`);
    return res.status(400).send('Webhook signature verification failed');
  }

  if (event.type === 'checkout.session.completed') {
    const stripeSession = event.data.object;
    const orderId = stripeSession.client_reference_id;

    if (orderId) {
      const order = await Order.findById(orderId);
      if (order && order.paymentStatus !== 'paid') {
        order.paymentStatus = 'paid';
        order.transactionId = stripeSession.payment_intent;
        await order.save();

        await PaymentTransaction.create({
          order: order._id,
          provider: 'STRIPE',
          transactionId: stripeSession.payment_intent,
          idempotencyKey: stripeSession.payment_intent,
          amount: stripeSession.amount_total / 100,
          currency: 'KES',
          status: 'SUCCESS',
          processedAt: new Date(),
          rawResponse: stripeSession
        });

        emailQueue.add('orderConfirmation', {
          orderId: order._id.toString(),
          orderNumber: order.orderNumber
        }).catch((error) => console.error('Stripe email enqueue failed:', error.message));
      }
    }
  }

  return res.json({ received: true });
});
