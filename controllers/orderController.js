// controllers/orderController.js - ENHANCED WITH SECURITY
import asyncHandler from 'express-async-handler';
import Order from '../models/Order.js';
import Product from '../models/Product.js';
import User from '../models/User.js';
import Settings from '../models/Settings.js';
import { calculateShipping } from '../utils/shippingCalculator.js';
import { sendOrderConfirmationEmailHelper } from '../utils/orderEmailSender.js';
import mongoose from 'mongoose';
import { v4 as uuidv4 } from 'uuid';
import { sanitizeObject, sanitizeEmail, sanitizePhone, sanitizeAmount } from '../utils/inputSanitizer.js';
import sendEmail from '../utils/sendEmail.js';
import { getOrderConfirmationEmail, getOrderStatusEmail, getOrderAwaitingPaymentEmail, getPaymentReportReceivedCustomerEmail } from '../utils/emailTemplates.js';
import { sendLowStockAlert, sendNewOrderAwaitingPaymentAdminAlert, sendNewOrderAdminAlert, sendPaymentReportedAdminAlert, sendCustomerDeliveryConfirmationAdminAlert } from '../utils/adminNotificationService.js';
import { generateReceiptPDF, resolveReceiptIdentifiers } from '../utils/receiptGenerator.js';
import Coupon from '../models/Coupon.js';
import Subscription from '../models/Subscription.js';
import AbandonedCheckout from '../models/AbandonedCheckout.js';
import { randomBytes } from 'node:crypto';
import { computeTotals, PricingError } from '../services/pricingService.js';
import { ensureGuestCartToken, getCart as getRedisCart, hashToken } from '../services/cartService.js';
import { canAccessOrder, ORDER_NOT_FOUND_RESPONSE } from '../services/orderAccessService.js';
import { formatMpesaPhoneNumber } from '../utils/mpesaUtils.js';
import { recordFunnelEvent } from './funnelController.js';
import { computeInitialReservationExpiry, extendReservationForReport } from '../services/stockReservationService.js';
import { hasAnyVerifiedPayment, handleCustomerPaymentReport } from '../services/paybillLedgerService.js';
import { broadcastOrderUpdate, orderEvents } from '../utils/orderEvents.js';
import { reconcileOrderStkIfDue } from './paymentController.js';

// @desc    Create new order (guest or logged-in user)
// @route   POST /api/orders
// @access  Public (optionalAuth)
const createOrder = asyncHandler(async (req, res) => {
  let session = null;
  let useTransaction = false;

  try {
    session = await mongoose.startSession();
    session.startTransaction();
    useTransaction = true;
  } catch (sessErr) {
    console.warn('⚠️ MongoDB transactions unavailable, continuing without transaction:', sessErr.message);
    if (session) {
      try { await session.endSession(); } catch (_) { }
      session = null;
    }
  }

  const sessionOpt = useTransaction && session ? { session } : {};

  const abortAndEnd = async () => {
    if (useTransaction && session) {
      try { await session.abortTransaction(); } catch (_) { }
      try { session.endSession(); } catch (_) { }
    }
  };

  try {
    const rawIdempotencyKey = String(
      req.get('Idempotency-Key') || req.body?.idempotencyKey || ''
    ).trim();

    if (!rawIdempotencyKey || rawIdempotencyKey.length < 8 || rawIdempotencyKey.length > 128) {
      await abortAndEnd();
      return res.status(400).json({
        success: false,
        code: 'MISSING_IDEMPOTENCY_KEY',
        message: 'An Idempotency-Key header is required to create an order.'
      });
    }

    const userId = req.user?._id || null;
    if (req.user) {
      const isPrivilegedAdmin = req.user.userType === 'admin' || ['admin', 'super-admin', 'super_admin', 'owner', 'fulfillment_staff'].includes(req.user.role);
      if (isPrivilegedAdmin) {
        await abortAndEnd();
        return res.status(403).json({
          success: false,
          message: 'Administrator accounts cannot place customer orders. Please use a customer account.'
        });
      }
    }

    const guestToken = !userId
      ? (req.guest?.token || req.cookies?.guest_token || ensureGuestCartToken(req, res))
      : (req.guest?.token || req.cookies?.guest_token || null);
    const guestTokenHash = guestToken ? hashToken(guestToken) : null;

    // 1. Idempotency check scoped to the buyer session (userId or guestTokenHash)
    const idempotencyScope = userId
      ? { userId, idempotencyKey: rawIdempotencyKey }
      : { guestTokenHash, idempotencyKey: rawIdempotencyKey };

    const existingOrder = await Order.findOne(idempotencyScope, null, sessionOpt);
    if (existingOrder) {
      await abortAndEnd();
      return res.status(200).json({
        success: true,
        idempotent: true,
        message: 'Existing order retrieved.',
        orderId: existingOrder._id,
        orderNumber: existingOrder.orderNumber,
        total: existingOrder.total,
        status: existingOrder.status,
        data: existingOrder
      });
    }

    // 2. Extract and normalize contact & shipping from either new or legacy request shape
    const rawContact = sanitizeObject(req.body?.contact || {});
    const rawShipping = sanitizeObject(req.body?.shipping || {});
    const rawLegacyAddress = sanitizeObject(req.body?.shippingAddress || {});

    const rawName = String(
      rawContact.name ||
      rawLegacyAddress.name ||
      `${rawLegacyAddress.firstName || ''} ${rawLegacyAddress.lastName || ''}`.trim() ||
      (req.user ? `${req.user.firstName || ''} ${req.user.lastName || ''}`.trim() : '')
    ).trim();

    const rawPhone = String(
      rawContact.phone ||
      req.body?.phone ||
      rawLegacyAddress.phone ||
      req.user?.phone ||
      ''
    ).trim();

    const rawEmail = sanitizeEmail(
      rawContact.email ||
      req.body?.email ||
      rawLegacyAddress.email ||
      req.user?.email ||
      ''
    );

    const county = String(
      rawShipping.county ||
      req.body?.county ||
      rawLegacyAddress.county ||
      ''
    ).trim();

    const town = String(
      rawShipping.town ||
      req.body?.town ||
      rawLegacyAddress.town ||
      rawLegacyAddress.city ||
      ''
    ).trim();

    const address = String(
      rawShipping.address ||
      req.body?.address ||
      rawLegacyAddress.address ||
      rawLegacyAddress.landmark ||
      ''
    ).trim();

    let normalizedPhone;
    try {
      normalizedPhone = formatMpesaPhoneNumber(rawPhone);
    } catch (phoneErr) {
      await abortAndEnd();
      return res.status(400).json({
        success: false,
        code: 'INVALID_PHONE',
        message: phoneErr.message
      });
    }

    if (!rawName || rawName.length < 2) {
      await abortAndEnd();
      return res.status(400).json({
        success: false,
        code: 'INVALID_NAME',
        message: 'Full name is required.'
      });
    }

    if (!county) {
      await abortAndEnd();
      return res.status(400).json({
        success: false,
        code: 'INVALID_COUNTY',
        message: 'Delivery county is required.'
      });
    }

    if (!town) {
      await abortAndEnd();
      return res.status(400).json({
        success: false,
        code: 'INVALID_TOWN',
        message: 'Delivery area or town is required.'
      });
    }

    if (!address || address.length < 3) {
      await abortAndEnd();
      return res.status(400).json({
        success: false,
        code: 'INVALID_ADDRESS',
        message: 'Delivery address or landmark is required.'
      });
    }

    const paymentMethod = String(req.body?.paymentMethod || 'mpesa').toLowerCase();
    const promoCode = String(req.body?.promoCode || req.body?.couponCode || '').trim();
    const notes = String(req.body?.notes || '').trim();

    // 3. Read cart items (from request body or Redis cart) and compute authoritative totals
    let rawItems = Array.isArray(req.body?.items) && req.body.items.length > 0
      ? req.body.items
      : null;

    if (!rawItems) {
      const serverCart = await getRedisCart({ userId, guestToken });
      rawItems = serverCart.items || [];
    }

    let pricing;
    try {
      pricing = await computeTotals({
        cartItems: rawItems,
        county,
        town,
        promoCode,
        clientDisplayedTotal: req.body?.clientDisplayedTotal ?? req.body?.totalAmount ?? null
      });
    } catch (pricingErr) {
      await abortAndEnd();
      if (pricingErr instanceof PricingError) {
        return res.status(pricingErr.statusCode || 400).json({
          success: false,
          code: pricingErr.code,
          message: pricingErr.message,
          details: pricingErr.details
        });
      }
      throw pricingErr;
    }

    // Increment coupon usage count if a valid promo code was applied
    if (pricing.promoCode) {
      await Coupon.updateOne(
        { code: pricing.promoCode },
        { $inc: { usedCount: 1 } },
        sessionOpt
      );
    }

    // 4. Generate human-readable unique orderNumber (e.g. RF-2026-000123) and accessToken
    const year = new Date().getFullYear();
    let orderNumber = `RF-${year}-${String(Math.floor(100000 + Math.random() * 900000))}`;
    for (let i = 0; i < 5; i++) {
      const exists = await Order.exists({ orderNumber });
      if (!exists) break;
      orderNumber = `RF-${year}-${String(Math.floor(100000 + Math.random() * 900000))}`;
    }

    let trackingNumber = Math.floor(1000 + Math.random() * 9000).toString();
    for (let i = 0; i < 5; i++) {
      const exists = await Order.exists({
        trackingNumber,
        orderStatus: { $ne: 'cancelled' },
        fulfillmentStatus: { $ne: 'delivered' }
      });
      if (!exists) break;
      trackingNumber = Math.floor(1000 + Math.random() * 9000).toString();
    }

    const accessToken = randomBytes(24).toString('base64url');
    const accessTokenHash = hashToken(accessToken);

    const orderItems = pricing.items.map((item) => ({
      productId: item.productId,
      product: item.productId,
      name: item.name,
      unitPrice: item.unitPrice,
      price: item.unitPrice,
      qty: item.qty,
      quantity: item.qty,
      size: item.size || 'Standard',
      grind: item.grind,
      image: item.image || '/default-product.jpg',
      itemTotal: item.itemTotal
    }));

    const order = new Order({
      orderNumber,
      trackingNumber,
      userId: userId || null,
      user: userId || null,
      guestTokenHash,
      accessTokenHash,
      contact: {
        name: rawName,
        phone: normalizedPhone,
        ...(rawEmail ? { email: rawEmail } : {})
      },
      shipping: {
        county,
        town,
        address,
        country: 'Kenya'
      },
      items: orderItems,
      itemsTotal: pricing.itemsTotal,
      discount: pricing.discount,
      deliveryFee: pricing.deliveryFee,
      subtotal: pricing.itemsTotal,
      shippingCost: pricing.deliveryFee,
      discountAmount: pricing.discount,
      tax: 0,
      total: pricing.total,
      couponCode: pricing.promoCode || undefined,
      paymentMethod: ['mpesa', 'paybill', 'cod', 'card'].includes(paymentMethod) ? paymentMethod : 'mpesa',
      idempotencyKey: rawIdempotencyKey,
      notes,
      status: pricing.total === 0 ? 'paid' : 'pending_payment',
      orderStatus: 'open',
      paymentStatus: pricing.total === 0 ? 'paid' : 'pending',
      fulfillmentStatus: 'unfulfilled',
      roastStage: 'pending',
      reservationStartedAt: new Date(),
      reservationExpiresAt: computeInitialReservationExpiry(paymentMethod),
      paymentExpiresAt: computeInitialReservationExpiry(paymentMethod),
      expiresAt: computeInitialReservationExpiry(paymentMethod),
      totalPaid: 0,
      outstandingBalance: pricing.total,
      orderEvents: [
        {
          status: 'ORDER_CREATED',
          note: `Order created (${userId ? 'registered buyer' : 'guest checkout'}) via ${paymentMethod}`,
          user: userId || null
        }
      ]
    });

    const savedOrder = await order.save(sessionOpt);

    // 5. Reserve product stock atomically
    for (const item of orderItems) {
      const baseProduct = await Product.findById(item.productId, null, sessionOpt);
      if (!baseProduct) continue;

      if (baseProduct.isBundle && Array.isArray(baseProduct.bundleDetails)) {
        for (const detail of baseProduct.bundleDetails) {
          const totalToIncrement = detail.quantity * item.qty;
          await Product.findOneAndUpdate(
            { _id: detail.product },
            { $inc: { 'inventory.reservedStock': totalToIncrement } },
            sessionOpt
          );
        }
      } else {
        const updatedProduct = await Product.findOneAndUpdate(
          { _id: item.productId },
          { $inc: { 'inventory.reservedStock': item.qty } },
          { ...sessionOpt, new: true }
        );

        if (updatedProduct && updatedProduct.inventory?.lowStockThreshold !== undefined) {
          if (updatedProduct.availableStock <= updatedProduct.inventory.lowStockThreshold) {
            sendLowStockAlert(updatedProduct).catch(console.error);
          }
        }
      }
    }

    if (useTransaction && session) {
      await session.commitTransaction();
      session.endSession();
    }

    // Dispatch order confirmation email to customer asynchronously
    // Paybill & M-Pesa STK orders: Defer confirmation + receipt email until payment is confirmed.
    const normalizedMethod = String(savedOrder.paymentMethod || '').toLowerCase();
    if (normalizedMethod !== 'paybill' && normalizedMethod !== 'mpesa') {
      sendOrderConfirmationEmailHelper(savedOrder).catch((emailErr) => {
        console.error(`❌ [Order Email] Failed to send order creation email for #${savedOrder.orderNumber}:`, emailErr.message);
      });
    }

    const orderResponse = savedOrder.toObject ? savedOrder.toObject() : { ...savedOrder };
    orderResponse.accessToken = accessToken;
    orderResponse.trackingUrl = `/track-order/${savedOrder.orderNumber}?token=${encodeURIComponent(accessToken)}`;
    orderResponse.priceChanged = pricing.priceChanged;

    return res.status(201).json({
      success: true,
      message: 'Order created.',
      orderId: savedOrder._id,
      orderNumber: savedOrder.orderNumber,
      accessToken,
      trackingUrl: orderResponse.trackingUrl,
      itemsTotal: pricing.itemsTotal,
      discount: pricing.discount,
      deliveryFee: pricing.deliveryFee,
      total: pricing.total,
      status: savedOrder.status,
      priceChanged: pricing.priceChanged,
      data: orderResponse
    });
  } catch (error) {
    await abortAndEnd();
    console.error('❌ Order creation error:', error);

    if (error.name === 'ValidationError') {
      const errors = Object.values(error.errors).map((err) => err.message);
      return res.status(400).json({
        success: false,
        message: 'Validation failed',
        errors
      });
    }

    return res.status(500).json({
      success: false,
      message: 'Failed to create order',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

// @desc    Get user orders
// @route   GET /api/orders/my
// @access  Private
const getUserOrders = asyncHandler(async (req, res) => {
  if (!req.user || !req.user._id) {
    console.error('❌ getUserOrders: req.user is missing or incomplete', {
      hasUser: !!req.user,
      userId: req.user?._id
    });
    return res.status(401).json({
      success: false,
      message: 'Not authorized, user context missing'
    });
  }

  const userId = req.user._id;
  const page = parseInt(req.query.page) || 1;
  const limit = parseInt(req.query.limit) || 10;
  const skip = (page - 1) * limit;

  // Query by user ID OR user's registered email/phone to ensure past orders are never missed
  const userEmails = [req.user.email].filter(Boolean).map(e => e.trim().toLowerCase());
  const rawPhones = [req.user.phone].filter(Boolean).map(p => p.trim());
  const phoneVariants = new Set();
  rawPhones.forEach(p => {
    phoneVariants.add(p);
    const digits = p.replace(/\D/g, '');
    if (digits.length >= 9) {
      const last9 = digits.slice(-9);
      phoneVariants.add(last9);
      phoneVariants.add(`0${last9}`);
      phoneVariants.add(`254${last9}`);
      phoneVariants.add(`+254${last9}`);
    }
  });
  const userPhones = Array.from(phoneVariants);

  const userConditions = [{ user: userId }, { userId: userId }];
  if (userEmails.length > 0) {
    const emailRegexes = userEmails.map(e => new RegExp(`^${e}$`, 'i'));
    userConditions.push({ 'shippingAddress.email': { $in: emailRegexes } });
    userConditions.push({ 'contact.email': { $in: emailRegexes } });
  }
  if (userPhones.length > 0) {
    userConditions.push({ 'shippingAddress.phone': { $in: userPhones } });
    userConditions.push({ 'contact.phone': { $in: userPhones } });
  }
  const userFilter = { $or: userConditions };

  try {
    const [ordersList, total] = await Promise.all([
      Order.find(userFilter)
        .select('orderNumber items total subtotal shippingCost discountAmount tax shippingAddress paymentMethod paymentStatus orderStatus fulfillmentStatus roastStage transactionId trackingNumber customerDeliveredConfirmed customerDeliveredConfirmedAt createdAt')
        .populate('items.product', 'name images price category')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limit)
        .lean(),
      Order.countDocuments(userFilter)
    ]);

    // Manually map virtual fields to preserve lean query performance
    const orders = ordersList.map(order => {
      let status = 'Confirmed';
      if (order.orderStatus === 'cancelled') status = 'Cancelled';
      else if (order.fulfillmentStatus === 'returned') status = 'Returned';
      else if (order.fulfillmentStatus === 'delivered') status = 'Delivered';
      else if (order.fulfillmentStatus === 'shipped') status = 'Shipped';
      else if (order.fulfillmentStatus === 'packed' || order.roastStage === 'packaged') status = 'Packed';
      else if (['roasting_in_progress', 'roast_scheduled', 'resting_quality_check'].includes(order.roastStage)) status = 'Roasting';
      else if (order.paymentStatus === 'paid') status = 'Processing';
      else if (order.paymentStatus === 'failed') status = 'Payment Failed';

      return {
        ...order,
        status, // preserve backward compatible virtual 'status'
        id: order._id.toString()
      };
    });

    res.json({
      success: true,
      data: {
        orders,
        pagination: {
          page: parseInt(page),
          limit: parseInt(limit),
          total,
          pages: Math.ceil(total / limit)
        }
      }
    });
  } catch (error) {
    console.error('Get user orders error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch orders'
    });
  }
});

// @desc    Get order by ID
// @route   GET /api/orders/:id
// @access  Public (optionalAuth + orderAccessService)
const getOrderById = asyncHandler(async (req, res) => {
  try {
    const { id } = req.params;

    let order;
    if (mongoose.Types.ObjectId.isValid(id)) {
      order = await Order.findById(id)
        .populate('user', 'firstName lastName email phone role')
        .populate('items.product', 'name images price category');
    }

    if (!order) {
      order = await Order.findOne({
        $or: [
          { orderNumber: id },
          { trackingNumber: id }
        ]
      })
        .populate('user', 'firstName lastName email phone role')
        .populate('items.product', 'name images price category');
    }

    // Identical 404 response for both "not found" and "not allowed"
    if (!order || !canAccessOrder(order, req)) {
      return res.status(404).json(ORDER_NOT_FOUND_RESPONSE);
    }

    const orderObj = order.toObject ? order.toObject() : { ...order };
    delete orderObj.guestTokenHash;
    delete orderObj.accessTokenHash;

    return res.json({
      success: true,
      data: orderObj
    });
  } catch (error) {
    console.error('❌ Get order by ID/Number error:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to fetch order details',
      error: process.env.NODE_ENV === 'development' ? error.message : undefined
    });
  }
});

// @desc    Get all orders (Admin)
// @route   GET /api/orders
// @access  Private/Admin
const getOrders = asyncHandler(async (req, res) => {
  const {
    page = 1,
    limit = 10,
    status,
    fulfillmentStatus,
    paymentStatus,
    search,
    startDate,
    endDate
  } = req.query;

  const skip = (parseInt(page) - 1) * parseInt(limit);
  let filter = {};

  try {
    // Fulfillment Status Filter
    const effectiveFulfill = fulfillmentStatus || status;
    if (effectiveFulfill && effectiveFulfill !== 'all') {
      filter.fulfillmentStatus = effectiveFulfill;
    }

    // Payment Status Filter
    if (paymentStatus && paymentStatus !== 'all') {
      filter.paymentStatus = paymentStatus;
    }

    // Date Range Filter
    if (startDate || endDate) {
      filter.createdAt = {};
      if (startDate) {
        const d = new Date(startDate);
        if (!isNaN(d.getTime())) {
          d.setHours(0, 0, 0, 0);
          filter.createdAt.$gte = d;
        }
      }
      if (endDate) {
        const d = new Date(endDate);
        if (!isNaN(d.getTime())) {
          d.setHours(23, 59, 59, 999);
          filter.createdAt.$lte = d;
        }
      }
    }

    // Search Filter
    if (search) {
      filter.$or = [
        { orderNumber: { $regex: search, $options: 'i' } },
        { 'shippingAddress.firstName': { $regex: search, $options: 'i' } },
        { 'shippingAddress.lastName': { $regex: search, $options: 'i' } },
        { 'shippingAddress.email': { $regex: search, $options: 'i' } }
      ];
    }

    const [orders, total] = await Promise.all([
      Order.find(filter)
        .select('orderNumber totalAmount paymentStatus fulfillmentStatus createdAt user shippingAddress.email shippingAddress.phone')
        .populate('user', 'firstName lastName email phone')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(parseInt(limit))
        .lean(),
      Order.countDocuments(filter)
    ]);

    res.json({
      success: true,
      data: {
        orders,
        pagination: {
          page: parseInt(page),
          current: parseInt(page),
          limit: parseInt(limit),
          total,
          pages: Math.ceil(total / limit)
        }
      }
    });
  } catch (error) {
    console.error('Get orders error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to fetch orders: ' + error.message
    });
  }
});

// @desc    Update order status
// @route   PUT /api/orders/:id/status
// @access  Private/Admin
// @desc    Update order status
// @route   PUT /api/orders/:id/status
// @access  Private/Admin
const updateOrderStatus = asyncHandler(async (req, res) => {
  const {
    orderStatus,
    paymentStatus,
    fulfillmentStatus,
    trackingNumber,
    adminNotes,
    location,
    message
  } = req.body;

  const order = await Order.findById(req.params.id);

  if (!order) {
    res.status(404);
    throw new Error('Order not found');
  }

  // Server-Side Transition Validation Matrix
  if (paymentStatus && order.paymentStatus !== paymentStatus) {
    if (paymentStatus === 'refunded') {
      res.status(400);
      throw new Error('Refunding must be processed through the Initiate Refund action endpoint.');
    }
    if (paymentStatus === 'paid') {
      res.status(400);
      throw new Error('Record payments via Confirm Payment / Manual Override so a receipt and audit trail are created.');
    }
    if (!Order.validateTransition('paymentStatus', order.paymentStatus, paymentStatus)) {
      res.status(400);
      throw new Error(`Invalid payment status transition from '${order.paymentStatus}' to '${paymentStatus}'.`);
    }
  }

  if (fulfillmentStatus && order.fulfillmentStatus !== fulfillmentStatus) {
    if (!Order.validateTransition('fulfillmentStatus', order.fulfillmentStatus, fulfillmentStatus)) {
      res.status(400);
      throw new Error(`Invalid fulfillment status transition from '${order.fulfillmentStatus}' to '${fulfillmentStatus}'.`);
    }
  }

  if (orderStatus && order.orderStatus !== orderStatus) {
    if (!Order.validateTransition('orderStatus', order.orderStatus, orderStatus)) {
      res.status(400);
      throw new Error(`Invalid overall order status transition from '${order.orderStatus}' to '${orderStatus}'.`);
    }
  }

  // Track changes for history logging
  const changes = [];

  // Status Label Map for better UX
  const STATUS_LABELS = {
    unfulfilled: 'Confirmed',
    packed: 'Processing',
    shipped: 'Shipped',
    delivered: 'Delivered',
    returned: 'Returned'
  };

  // 1. Update Payment Status
  if (paymentStatus && order.paymentStatus !== paymentStatus) {
    order.paymentStatus = paymentStatus;
    changes.push(`Payment status updated to ${paymentStatus}`);

    // Auto-update event log
    order.orderEvents.push({
      status: 'PAYMENT_UPDATE',
      note: `Payment status changed to ${paymentStatus} by admin`,
      user: req.user._id
    });
  }

  // 2. Update Fulfillment Status
  if (fulfillmentStatus && order.fulfillmentStatus !== fulfillmentStatus) {
    // Validation for tracking number
    if (fulfillmentStatus === 'shipped' && !trackingNumber && !order.trackingNumber) {
      res.status(400);
      throw new Error('Tracking number is required when marking an order as shipped.');
    }

    const previousFulfillmentStatus = order.fulfillmentStatus;
    order.fulfillmentStatus = fulfillmentStatus;
    const fulfillmentLabel = STATUS_LABELS[fulfillmentStatus] || fulfillmentStatus;
    changes.push(`Fulfillment status updated to ${fulfillmentLabel}`);

    // Auto-update event log
    order.orderEvents.push({
      status: 'FULFILLMENT_UPDATE',
      note: `Fulfillment status changed to ${fulfillmentLabel} by admin`,
      user: req.user._id
    });

    // Award loyalty points and update streak if marked delivered
    if (fulfillmentStatus === 'delivered' && previousFulfillmentStatus !== 'delivered') {
      const User = (await import('../models/User.js')).default;
      const user = await User.findById(order.user);
      if (user) {
        let streak = user.reorderStreak || 0;
        let multiplier = user.streakBonusMultiplier || 1.0;
        const lastOrder = user.lastOrderDate;
        const now = new Date();

        if (lastOrder) {
          const diffTime = Math.abs(now - new Date(lastOrder));
          const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
          if (diffDays <= 28) {
            streak += 1;
          } else {
            streak = 1;
          }
        } else {
          streak = 1;
        }

        multiplier = Math.min(2.0, 1.0 + Math.floor(streak / 3) * 0.1);

        user.reorderStreak = streak;
        user.streakBonusMultiplier = multiplier;
        user.lastOrderDate = now;
        user.pointsExpiryDate = new Date(now.getTime() + 12 * 30 * 24 * 60 * 60 * 1000); // 12 months

        // Compute running average of last 5 delivered orders reorder days
        const Order = mongoose.model('Order');
        const deliveredOrders = await Order.find({
          user: user._id,
          fulfillmentStatus: 'delivered'
        })
          .sort({ createdAt: -1 })
          .limit(5)
          .select('createdAt');

        const orderDates = deliveredOrders.map(o => o.createdAt);
        if (!orderDates.some(d => d.getTime() === order.createdAt.getTime())) {
          orderDates.unshift(order.createdAt);
        }
        const last5Dates = orderDates.slice(0, 5);

        let averageReorderDays = null;
        if (last5Dates.length >= 2) {
          let totalDays = 0;
          for (let i = 0; i < last5Dates.length - 1; i++) {
            const diffMs = new Date(last5Dates[i]) - new Date(last5Dates[i + 1]);
            totalDays += diffMs / (1000 * 60 * 60 * 24);
          }
          averageReorderDays = totalDays / (last5Dates.length - 1);
        }
        user.averageReorderDays = averageReorderDays;

        await user.save();

        const earnedPoints = Math.floor(order.total * 0.05 * multiplier);
        if (earnedPoints > 0) {
          const { mutateLoyaltyPoints } = await import('./authController.js');
          await mutateLoyaltyPoints(
            user._id,
            earnedPoints,
            'earned_order',
            { orderId: order._id }
          );
        }
      }
    }
  }

  // 3. Update Overall Order Status (Optional, often derived, but allow manual override)
  if (orderStatus && order.orderStatus !== orderStatus) {
    order.orderStatus = orderStatus;
    changes.push(`Order status updated to ${orderStatus}`);

    order.orderEvents.push({
      status: 'ORDER_UPDATE',
      note: `Order status changed to ${orderStatus} by admin`,
      user: req.user._id
    });
  }

  // Update Metadata
  if (trackingNumber) order.trackingNumber = trackingNumber;
  if (adminNotes) order.notes = adminNotes; // Map adminNotes to notes or new field

  // Legacy support: Update statusUpdatedAt if any change
  if (changes.length > 0) {
    order.statusUpdatedAt = new Date();
  }

  // Add to legacy trackingHistory for backward compatibility / frontend display
  if (changes.length > 0) {
    const rawFulfill = fulfillmentStatus || order.fulfillmentStatus;
    const historyStatus = STATUS_LABELS[rawFulfill] || rawFulfill;

    order.trackingHistory.push({
      status: historyStatus.toLowerCase(), // Store lowercase for icon mapping
      location: location || '',
      message: message || changes.join('. '),
      timestamp: new Date()
    });
  }

  const updatedOrder = await order.save();

  // Re-populate for frontend consistency
  await updatedOrder.populate('user', 'firstName lastName email');

  // SEND EMAIL NOTIFICATION (Only for significant fulfillment/payment changes)
  if ((fulfillmentStatus && ['packed', 'shipped', 'delivered', 'returned'].includes(fulfillmentStatus)) || message) {
    try {
      // Fetch store logo
      let logoUrl;
      try {
        const { default: Settings } = await import('../models/Settings.js');
        const settings = await Settings.getSettings();
        logoUrl = settings?.store?.logo;
      } catch (e) {
        // ignore
      }

      // Determine effective status for email (use label)
      const rawStatus = fulfillmentStatus || order.fulfillmentStatus;
      const emailStatus = STATUS_LABELS[rawStatus] || rawStatus;

      const recipientEmail = updatedOrder.contact?.email || updatedOrder.shippingAddress?.email || updatedOrder.user?.email;
      const recipientName = updatedOrder.contact?.name ||
        updatedOrder.shippingAddress?.name ||
        (updatedOrder.shippingAddress?.firstName ? `${updatedOrder.shippingAddress.firstName} ${updatedOrder.shippingAddress?.lastName || ''}`.trim() : null) ||
        (updatedOrder.user?.firstName ? `${updatedOrder.user.firstName} ${updatedOrder.user?.lastName || ''}`.trim() : null) ||
        'Valued Customer';

      if (recipientEmail) {
        const emailHtml = getOrderStatusEmail(
          recipientName,
          updatedOrder.orderNumber,
          emailStatus,
          updatedOrder.trackingNumber,
          message || `Your order is now ${emailStatus}.`,
          logoUrl,
          updatedOrder._id.toString()
        );

        // Dynamic subject based on status
        const subject = `Order Update: ${emailStatus} - #${updatedOrder.orderNumber}`;

        await sendEmail({
          to: recipientEmail,
          subject: subject,
          html: emailHtml
        });

        console.log(`📧 Status update email sent to ${recipientEmail} for #${updatedOrder.orderNumber}`);
      }
    } catch (emailError) {
      console.error('❌ Failed to send status update email:', emailError);
    }
  }

  res.json({
    success: true,
    message: 'Order status updated successfully',
    data: updatedOrder
  });
});

// @desc    Calculate shipping cost
// @route   POST /api/orders/shipping-cost
// @access  Public
const calculateShippingCost = asyncHandler(async (req, res) => {
  const { country = 'Kenya', county } = req.body;

  if (!country) {
    return res.status(400).json({
      success: false,
      message: 'Country is required'
    });
  }

  const isKenya = country.trim().toLowerCase() === 'kenya';
  if (isKenya && !county) {
    return res.status(400).json({
      success: false,
      message: 'County is required for delivery within Kenya'
    });
  }

  try {
    const { default: Settings } = await import('../models/Settings.js');
    const settings = await Settings.getSettings();
    const baseShippingPrice = settings?.payment?.shippingPrice ?? 500;

    let shippingCost = baseShippingPrice;
    let estimate = '1–2 business days';

    if (!isKenya) {
      const eastAfricanNeighbors = ['uganda', 'tanzania', 'rwanda', 'burundi', 'south sudan', 'ethiopia'];
      const isEastAfrica = eastAfricanNeighbors.includes(country.trim().toLowerCase());

      if (isEastAfrica) {
        shippingCost = 1200; // Regional East Africa Rate
        estimate = '3–5 business days (Regional Courier)';
      } else {
        shippingCost = 2500; // Worldwide International Air Express Rate
        estimate = '5–7 business days (DHL Express Worldwide)';
      }
    } else {
      // Check if admin has configured a custom county price
      const customRate = settings?.countyShipping?.find(
        item => item.county.toLowerCase() === (county || '').trim().toLowerCase()
      );

      if (customRate !== undefined && customRate !== null) {
        shippingCost = customRate.price;
        estimate = (county || '').toLowerCase() === 'nairobi' ? 'Same day / Next day' : '1–2 business days';
      } else {
        const { getShippingZone } = await import('../utils/kenyaLocations.js');
        const zone = getShippingZone(county);

        if (baseShippingPrice <= 50) {
          // Flat rate mode for nominal/promotional fees
          shippingCost = baseShippingPrice;
          estimate = '1–2 business days';
        } else {
          // Premium Adaptive Zone Scaling (relative to base standard fee)
          if (zone === 'Nairobi') {
            shippingCost = Math.max(0, baseShippingPrice - 300);
            estimate = 'Same day / Next day';
          } else if (zone === 'Metropolitan') {
            shippingCost = Math.max(0, baseShippingPrice - 150);
            estimate = '1–2 business days';
          } else if (zone === 'Major City') {
            shippingCost = Math.max(0, baseShippingPrice - 50);
            estimate = '1–2 business days';
          } else {
            // Rest of Kenya
            shippingCost = Math.max(0, baseShippingPrice + 100);
            estimate = '2–3 business days';
          }
        }
      }
    }

    res.json({
      success: true,
      data: {
        shippingCost,
        estimate,
        estimatedDays: estimate,
        country,
        county: isKenya ? county : undefined,
        currency: 'KES'
      }
    });
  } catch (error) {
    console.error('Calculate shipping error:', error);
    res.status(500).json({
      success: false,
      message: 'Failed to calculate shipping cost'
    });
  }
});

// @desc    Log a failed or abandoned checkout attempt
// @route   POST /api/orders/abandoned
// @access  Private
const logAbandonedCheckout = asyncHandler(async (req, res) => {
  const { items, totalAmount, paymentMethod, failureReason, shippingAddress } = req.body;

  const abandoned = await AbandonedCheckout.create({
    user: req.user._id,
    items,
    totalAmount,
    paymentMethod,
    failureReason,
    shippingAddress
  });

  res.status(201).json({
    success: true,
    data: abandoned
  });
});

// @desc    Get abandoned checkouts (Admin)
// @route   GET /api/orders/abandoned
// @access  Private/Admin
const getAbandonedCheckouts = asyncHandler(async (req, res) => {
  const abandoned = await AbandonedCheckout.find()
    .populate('user', 'firstName lastName email phone')
    .sort({ createdAt: -1 })
    .limit(50);

  res.json({
    success: true,
    data: abandoned
  });
});

// @desc    Generate PDF invoice for order
// @route   GET /api/orders/:id/invoice
// @access  Private
const generateOrderInvoice = asyncHandler(async (req, res) => {
  const order = await Order.findById(req.params.id)
    .populate('user', 'firstName lastName email');

  if (!order) {
    res.status(404);
    throw new Error('Order not found');
  }

  // Check if user owns the order or is admin
  if (order.user._id.toString() !== req.user._id.toString() && req.user.role !== 'admin') {
    res.status(403);
    throw new Error('Not authorized to access this invoice');
  }

  // Import invoice generator
  const { default: generateInvoice } = await import('../utils/invoiceGenerator.js');

  // Generate and stream PDF
  generateInvoice(order, res);
});

// @desc    Validate coupon code
// @route   POST /api/orders/validate-coupon
// @access  Private
const validateCoupon = asyncHandler(async (req, res) => {
  const { code, subtotal } = req.body;
  if (!code) {
    return res.status(400).json({ success: false, message: 'Coupon code is required' });
  }

  const coupon = await Coupon.findOne({ code: code.toUpperCase(), isActive: true });

  if (!coupon) {
    return res.status(404).json({ success: false, message: 'Invalid coupon code' });
  }

  if (!coupon.isValid()) {
    return res.status(400).json({ success: false, message: 'Coupon has expired or reached usage limit' });
  }

  if (subtotal && subtotal < coupon.minOrderAmount) {
    return res.status(400).json({
      success: false,
      message: `Minimum order amount for this coupon is KES ${coupon.minOrderAmount}`
    });
  }

  res.json({
    success: true,
    data: {
      code: coupon.code,
      discountType: coupon.discountType,
      discountAmount: coupon.discountAmount
    }
  });
});

// @route   POST /api/orders/:id/cancel
// @access  Private
const cancelOrder = asyncHandler(async (req, res) => {
  const order = await Order.findById(req.params.id);

  if (!order) {
    res.status(404);
    throw new Error('Order not found');
  }

  // Ensure user owns order or is admin
  if (order.user.toString() !== req.user._id.toString() && req.user.role !== 'admin') {
    res.status(403);
    throw new Error('Not authorized to cancel this order');
  }

  if (order.orderStatus === 'cancelled') {
    res.status(400);
    throw new Error('Order is already cancelled');
  }

  const hasPaid = await hasAnyVerifiedPayment(order._id);
  if (hasPaid && req.user.role !== 'admin') {
    res.status(400);
    throw new Error('Order cannot be modified or cancelled directly after payment has been verified. Please contact support.');
  }

  // Check condition 1: if status is not confirmed (i.e. not unfulfilled)
  const isConfirmed = order.fulfillmentStatus === 'unfulfilled';
  if (!isConfirmed) {
    res.status(400);
    throw new Error('Order cannot be cancelled after processing has begun.');
  }

  // Validate cancellationReason gracefully
  let cancellationReason = req.body?.cancellationReason || req.body?.reason || 'changed_mind';
  let cancellationNote = req.body?.cancellationNote || req.body?.note || '';
  const allowedReasons = [
    'changed_mind',
    'wrong_size_selected',
    'found_better_price',
    'payment_issue',
    'ordered_by_mistake',
    'customer_portal_cancellation',
    'other'
  ];
  if (!allowedReasons.includes(cancellationReason)) {
    cancellationNote = cancellationNote || cancellationReason;
    cancellationReason = 'other';
  }

  // Check condition 2: if order was placed more than 30 minutes ago
  let cancellationFee = 0;
  let cancellationFeeApplied = false;
  let cancellationWarning = '';
  const thirtyMinutesAgo = new Date(Date.now() - 30 * 60 * 1000);
  if (order.createdAt < thirtyMinutesAgo) {
    const settings = await Settings.findOne().select('cancellationFeeKES').lean();
    cancellationFee = settings?.cancellationFeeKES ?? 200;
    cancellationFeeApplied = true;
    cancellationWarning = 'Roasting may have already begun — a cancellation fee may apply.';
  }

  order.cancellationReason = cancellationReason;
  order.cancellationNote = cancellationNote || '';
  order.cancellationFee = cancellationFee;
  order.cancellationFeeApplied = cancellationFeeApplied;
  order.orderStatus = 'cancelled';

  order.orderEvents.push({
    status: 'CANCELLED',
    note: `Cancelled by customer. Reason: ${cancellationReason}. Warning: ${cancellationWarning}`,
    user: req.user._id
  });

  const session = await mongoose.startSession();
  try {
    session.startTransaction();

    // Refund remaining balance to store credit if order was paid
    if (order.paymentStatus === 'paid') {
      const refundAmount = Math.max(0, order.total - cancellationFee);
      if (refundAmount > 0) {
        const { mutateStoreCredit } = await import('./authController.js');
        await mutateStoreCredit(
          order.user,
          refundAmount,
          'earned_refund',
          { note: `Refund for cancelled order #${order.orderNumber} (minus KSh ${cancellationFee} fee)`, orderId: order._id },
          session
        );
      }
      order.paymentStatus = 'refunded';
    }

    // Revert loyalty points earned on this order
    // Find if user earned points on this order and reverse them
    const LoyaltyTransaction = (await import('../models/LoyaltyTransaction.js')).default;
    const earnedTxn = await LoyaltyTransaction.findOne({ orderId: order._id, type: 'earned_order' }).session(session);
    if (earnedTxn) {
      const { mutateLoyaltyPoints } = await import('./authController.js');
      await mutateLoyaltyPoints(
        order.user,
        -earnedTxn.points,
        'reversed_cancellation',
        { orderId: order._id },
        session
      );
    }

    // If points discount was applied at checkout, refund it (loyalty points spent reversal)
    const spentTxn = await LoyaltyTransaction.findOne({ orderId: order._id, type: 'spent_redemption' }).session(session);
    if (spentTxn) {
      const { mutateLoyaltyPoints } = await import('./authController.js');
      await mutateLoyaltyPoints(
        order.user,
        Math.abs(spentTxn.points),
        'earned_order', // return points
        { orderId: order._id },
        session
      );
    }

    // Also refund store credit spent on the order if any (concurrency safe reversal)
    const StoreCreditTransaction = (await import('../models/StoreCreditTransaction.js')).default;
    const spentCreditTxn = await StoreCreditTransaction.findOne({ orderId: order._id, type: 'spent_checkout' }).session(session);
    if (spentCreditTxn) {
      const { mutateStoreCredit } = await import('./authController.js');
      await mutateStoreCredit(
        order.user,
        Math.abs(spentCreditTxn.amount),
        'earned_refund',
        { note: `Reversal of store credit spent on cancelled order #${order.orderNumber}`, orderId: order._id },
        session
      );
    }

    await order.save({ session });

    // Replenish stock atomically by decrementing reservedStock
    for (const item of order.items) {
      await Product.findByIdAndUpdate(item.product, {
        $inc: { 'inventory.reservedStock': -item.quantity }
      }).session(session);
    }

    await session.commitTransaction();
  } catch (error) {
    await session.abortTransaction();
    throw error;
  } finally {
    session.endSession();
  }

  res.json({
    success: true,
    message: 'Order cancelled successfully and transactions reversed',
    cancellationWarning,
    data: order
  });
});

// @desc    Get order cancellation warning and preview
// @route   GET /api/orders/:id/cancel-warning
// @access  Private
const getCancelOrderWarning = asyncHandler(async (req, res) => {
  const order = await Order.findById(req.params.id);
  if (!order) {
    res.status(404);
    throw new Error('Order not found');
  }

  // Ensure user owns order or is admin
  if (order.user.toString() !== req.user._id.toString() && req.user.role !== 'admin') {
    res.status(403);
    throw new Error('Not authorized to access this order info');
  }

  let fee = 0;
  let warning = 'You can cancel this order for a full refund.';
  if (order.roastStage && order.roastStage !== 'none' && order.roastStage !== 'pending') {
    const settingsObj = await Settings.findOne().select('cancellationFeeKES').lean();
    fee = settingsObj?.cancellationFeeKES ?? 200;
    warning = `Roasting has already started for your order. Cancelling now will incur a KSh ${fee} cancellation fee.`;
  }

  res.json({
    success: true,
    data: {
      fee,
      warning,
      refundableAmount: Math.max(0, order.total - fee)
    }
  });
});

// @desc    Get order aggregates and report info
// @route   GET /api/orders/reports/aggregates
// @access  Private/Admin
const getOrderAggregates = asyncHandler(async (req, res) => {
  const aggregates = await Order.aggregate([
    {
      $group: {
        _id: null,
        totalSales: { $sum: '$total' },
        count: { $sum: 1 },
        avgOrderValue: { $avg: '$total' }
      }
    }
  ]);
  res.json({
    success: true,
    data: aggregates[0] || { totalSales: 0, count: 0, avgOrderValue: 0 }
  });
});

// @desc    Update roast stage of an order
// @route   PUT /api/orders/:id/roast-stage
// @access  Private/Admin
const updateRoastStage = asyncHandler(async (req, res) => {
  const { roastStage } = req.body;
  const order = await Order.findById(req.params.id);
  if (!order) {
    res.status(404);
    throw new Error('Order not found');
  }

  // Golden Rule: Don't let an order move to "Roasting" until its payment status is Paid.
  const roastingStages = ['roast_scheduled', 'roasting_in_progress', 'resting_quality_check', 'packaged', 'roasting'];
  if (roastingStages.includes(roastStage) && order.paymentStatus !== 'paid') {
    res.status(400);
    throw new Error('Cannot start roasting: Order payment status must be Paid before roasting can begin.');
  }

  order.roastStage = roastStage;
  if (['roasting_in_progress', 'roast_scheduled'].includes(roastStage) && order.fulfillmentStatus === 'unfulfilled') {
    order.fulfillmentStatus = 'roasting';
  } else if (roastStage === 'packaged' && ['unfulfilled', 'roasting'].includes(order.fulfillmentStatus)) {
    order.fulfillmentStatus = 'packed';
  }

  order.orderEvents.push({
    status: `ROAST_STAGE_${roastStage.toUpperCase()}`,
    note: `Roast stage transitioned to ${roastStage}`,
    user: req.user._id
  });
  await order.save();

  res.json({
    success: true,
    message: `Roast stage updated to ${roastStage}`,
    data: order
  });
});

// @desc    Public order lookup by phone number (returns safe brief list of matching orders)
// @route   GET /api/orders/track/by-phone
// @access  Public (optionalAuth + trackingLimiter)
const lookupOrdersByPhone = asyncHandler(async (req, res) => {
  const rawPhone = String(req.query.phone || '').trim();
  const digits = rawPhone.replace(/\D/g, '');
  if (!digits || digits.length < 9) {
    return res.status(400).json({
      success: false,
      message: 'Please provide a valid phone number (at least 9 digits).'
    });
  }

  const last9 = digits.slice(-9);
  const phoneRegex = new RegExp(`${last9}$`);

  const orders = await Order.find({
    $or: [
      { 'contact.phone': phoneRegex },
      { 'shippingAddress.phone': phoneRegex }
    ]
  })
    .sort({ createdAt: -1 })
    .limit(20)
    .populate('items.product', 'name')
    .lean();

  if (!orders || orders.length === 0) {
    return res.json({
      success: true,
      orders: [],
      message: 'No orders found matching this phone number.'
    });
  }

  const safeOrders = orders.map((ord) => {
    const firstItem = ord.items?.[0];
    const itemName = firstItem?.product?.name || firstItem?.name || 'Rerendet Highland Coffee';
    const totalItems = (ord.items || []).reduce((sum, item) => sum + (item.quantity || 1), 0);

    return {
      orderNumber: ord.orderNumber,
      total: ord.total,
      currency: 'KES',
      createdAt: ord.createdAt,
      status: ord.status || (ord.paymentStatus === 'paid' ? 'paid' : 'pending_payment'),
      paymentStatus: ord.paymentStatus,
      fulfillmentStatus: ord.fulfillmentStatus,
      itemCount: totalItems,
      firstItemName: itemName,
      hasAdditionalItems: (ord.items || []).length > 1
    };
  });

  return res.json({
    success: true,
    orders: safeOrders
  });
});

// @desc    Simple public status lookup by tracking code (no personal data returned)
// @route   GET /api/orders/track/by-code/:code
// @access  Public (rate limited)
const lookupOrderStatusByCode = asyncHandler(async (req, res) => {
  const code = String(req.params.code || '').replace(/^#/, '').trim();
  if (!code || code.length < 3 || code.length > 50) {
    return res.status(400).json({ success: false, message: 'Please enter a valid tracking code.' });
  }
  const escaped = code.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rx = new RegExp(`^${escaped}$`, 'i');
  const ord = await Order.findOne({ $or: [{ trackingNumber: rx }, { orderNumber: rx }] })
    .populate('items.product', 'name')
    .lean();

  if (!ord) {
    return res.json({ success: true, order: null, message: 'No matching order found for this tracking code.' });
  }

  const firstItem = ord.items?.[0];
  const itemName = firstItem?.product?.name || firstItem?.name || 'Rerendet Highland Coffee';
  const totalItems = (ord.items || []).reduce((sum, item) => sum + (item.quantity || 1), 0);

  return res.json({
    success: true,
    order: {
      orderNumber: ord.orderNumber,
      trackingNumber: ord.trackingNumber || '',
      total: ord.total,
      currency: 'KES',
      createdAt: ord.createdAt,
      status: ord.status || (ord.paymentStatus === 'paid' ? 'paid' : 'pending_payment'),
      paymentStatus: ord.paymentStatus,
      fulfillmentStatus: ord.fulfillmentStatus,
      itemCount: totalItems,
      firstItemName: itemName,
      hasAdditionalItems: (ord.items || []).length > 1
    }
  });
});

const formatSafeOrderData = (order) => {
  const contactName = order.contact?.name ||
    `${order.shippingAddress?.firstName || ''} ${order.shippingAddress?.lastName || ''}`.trim() ||
    order.user?.name ||
    'Customer';
  const contactPhone = order.contact?.phone || order.shippingAddress?.phone || order.user?.phone || '';

  const maskedAddress = {
    name: contactName,
    firstName: contactName.split(' ')[0] || 'Customer',
    lastName: contactName.split(' ').slice(1).join(' ') || '',
    address: order.shipping?.address || order.shippingAddress?.address || '',
    county: order.shipping?.county || order.shippingAddress?.county || '',
    town: order.shipping?.town || order.shippingAddress?.town || order.shippingAddress?.city || '',
    country: 'Kenya',
    phone: contactPhone ? (`+${contactPhone.slice(0, 5)}•••${contactPhone.slice(-3)}`) : '•••'
  };

  const isOrderPaid = order.paymentStatus === 'paid' || order.status === 'paid' || (order.totalPaid > 0 && order.totalPaid >= (order.total || 1));

  return {
    _id: order._id,
    orderNumber: order.orderNumber,
    trackingNumber: order.trackingNumber,
    status: order.status || (isOrderPaid ? 'paid' : 'pending_payment'),
    orderStatus: order.orderStatus,
    fulfillmentStatus: order.fulfillmentStatus,
    paymentStatus: order.paymentStatus,
    paymentMethod: order.paymentMethod,
    paymentExpiresAt: order.paymentExpiresAt,
    paymentGraceExpiresAt: order.paymentGraceExpiresAt,
    paymentReporting: (order.paymentReporting?.reported || order.paymentReporting?.lastRejectedCode || (order.paymentReporting?.rejectionCount || 0) > 0) ? {
      reported: Boolean(order.paymentReporting.reported),
      reportedMpesaCode: order.paymentReporting.reported ? (order.paymentReporting.reportedMpesaCode || order.paymentReporting.mpesaCode) : null,
      mpesaCode: order.paymentReporting.reported ? (order.paymentReporting.mpesaCode || order.paymentReporting.reportedMpesaCode) : null,
      reportedAt: order.paymentReporting.reportedAt,
      customerPhone: order.paymentReporting.customerPhone ? ('***-***-' + order.paymentReporting.customerPhone.slice(-4)) : undefined,
      rejectionCount: order.paymentReporting.rejectionCount || 0,
      maxAttempts: 3,
      lastRejectedCode: order.paymentReporting.lastRejectedCode || null,
      lastRejectionReason: order.paymentReporting.lastRejectionReason || null,
      rejectedAt: order.paymentReporting.rejectedAt || null
    } : undefined,
    paymentConfirmation: order.paymentConfirmation ? {
      mpesaCode: order.paymentConfirmation.mpesaCode,
      confirmedAt: order.paymentConfirmation.confirmedAt,
      amountReceived: order.paymentConfirmation.amountReceived
    } : null,
    paymentConfirmations: Array.isArray(order.paymentConfirmations) ? order.paymentConfirmations.map(c => ({
      mpesaCode: c.mpesaCode,
      amountReceived: c.amountReceived,
      confirmedAt: c.confirmedAt,
      receiptNumber: c.receiptNumber && /^#?REC-/i.test(String(c.receiptNumber))
        ? String(c.receiptNumber).replace(/^#/, '').toUpperCase()
        : resolveReceiptIdentifiers(order).cleanReceiptNo
    })) : [],
    receipt: isOrderPaid ? {
      receiptNumber: resolveReceiptIdentifiers(order).cleanReceiptNo,
      issueDate: order.receipt?.issueDate || order.updatedAt || order.createdAt,
      paymentType: order.receipt?.paymentType || 'full',
      hasReceipt: true
    } : null,
    items: order.items || [],
    itemsTotal: order.itemsTotal ?? order.subtotal,
    discount: order.discount ?? order.discountAmount ?? 0,
    subtotal: order.subtotal,
    deliveryFee: order.deliveryFee ?? order.shippingCost,
    total: order.total,
    totalPaid: order.totalPaid || 0,
    outstandingBalance: order.outstandingBalance !== undefined ? order.outstandingBalance : (isOrderPaid ? 0 : order.total),
    customerDeliveredConfirmed: Boolean(order.customerDeliveredConfirmed),
    trackingHistory: order.trackingHistory,
    estimatedDeliveryDate: order.estimatedDeliveryDate,
    contact: {
      name: contactName,
      phone: maskedAddress.phone
    },
    shipping: {
      county: maskedAddress.county,
      town: maskedAddress.town,
      address: maskedAddress.address
    },
    shippingAddress: maskedAddress,
    createdAt: order.createdAt
  };
};

// @desc    Public order tracking (requires guest session, accessToken, or orderNumber + phone)
// @route   GET /api/orders/track/:id
// @access  Public (optionalAuth + trackingLimiter)
const trackOrderPublic = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const cleanId = String(id || '').replace(/^#/, '').trim();

  let order;
  if (mongoose.Types.ObjectId.isValid(cleanId)) {
    order = await Order.findById(cleanId).lean();
  }

  if (!order) {
    order = await Order.findOne({
      $or: [
        { orderNumber: new RegExp(`^#?${cleanId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
        { trackingNumber: cleanId }
      ]
    }).lean();
  }

  // Enforce order access rules: never return an order by ID alone; return identical 404 for not found and not allowed
  if (!order || !canAccessOrder(order, req)) {
    return res.status(404).json(ORDER_NOT_FOUND_RESPONSE);
  }

  // Active Daraja reconciliation for pending STK pushes so tracking screens settle automatically
  if (order.paymentStatus !== 'paid' && order.orderStatus !== 'cancelled') {
    try {
      await reconcileOrderStkIfDue(order);
      const refreshed = await Order.findById(order._id).lean();
      if (refreshed) order = refreshed;
    } catch (_) {}
  }

  const safeOrderData = formatSafeOrderData(order);

  return res.json({
    success: true,
    data: safeOrderData
  });
});

// @desc    Live Server-Sent Events (SSE) Stream for Instant Real-Time Order Tracking
// @route   GET /api/orders/track/:id/live
// @access  Public (optionalAuth)
const streamOrderUpdates = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const cleanId = String(id || '').replace(/^#/, '').trim();

  let order;
  if (mongoose.Types.ObjectId.isValid(cleanId)) {
    order = await Order.findById(cleanId).lean();
  }
  if (!order) {
    order = await Order.findOne({
      $or: [
        { orderNumber: new RegExp(`^#?${cleanId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') },
        { trackingNumber: cleanId }
      ]
    }).lean();
  }

  if (!order || !canAccessOrder(order, req)) {
    return res.status(404).json(ORDER_NOT_FOUND_RESPONSE);
  }

  // Set SSE Headers
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') {
    res.flushHeaders();
  }

  const orderNumLower = String(order.orderNumber || '').toLowerCase();
  const orderIdStr = String(order._id);

  // Send initial state immediately
  const initialData = formatSafeOrderData(order);
  res.write(`data: ${JSON.stringify({ type: 'initial', data: initialData })}\n\n`);

  // Listener for real-time broadcasts
  const onOrderUpdated = async (updatedOrder) => {
    try {
      const uOrderNum = String(updatedOrder.orderNumber || '').toLowerCase();
      const uIdStr = String(updatedOrder._id);

      if (uOrderNum === orderNumLower || uIdStr === orderIdStr) {
        const fresh = await Order.findById(order._id).lean();
        if (fresh) {
          const freshData = formatSafeOrderData(fresh);
          res.write(`data: ${JSON.stringify({ type: 'update', data: freshData })}\n\n`);
        }
      }
    } catch (e) {
      console.error('SSE update delivery error:', e);
    }
  };

  orderEvents.on('orderUpdated', onOrderUpdated);

  // Heartbeat ping every 20 seconds
  const heartbeat = setInterval(() => {
    try {
      res.write(': heartbeat\n\n');
    } catch (_) {}
  }, 20000);

  req.on('close', () => {
    clearInterval(heartbeat);
    orderEvents.removeListener('orderUpdated', onOrderUpdated);
  });
});

// @desc    Customer Reports Paybill Payment ("I've made the payment")
// @route   POST /api/orders/:id/report-payment
// @access  Public (Order ID or Order Number)
const reportPayment = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { mpesaCode, customerPhone, notes } = req.body;

  let order;
  if (mongoose.Types.ObjectId.isValid(id)) {
    order = await Order.findById(id);
  }
  if (!order) {
    order = await Order.findOne({ orderNumber: id });
  }

  if (!order) {
    return res.status(404).json({
      success: false,
      message: 'Order not found.'
    });
  }

  const result = await handleCustomerPaymentReport({
    order,
    mpesaCode,
    customerPhone,
    notes,
    reqUser: req.user,
    sourceIp: req.ip || req.socket?.remoteAddress || 'unknown'
  });

  if (!result.success) {
    return res.status(400).json({
      success: false,
      code: result.code || 'INVALID_REPORT',
      message: result.message
    });
  }

  // Broadcast real-time update to active tracking screens
  broadcastOrderUpdate(order);

  return res.json({
    success: result.success,
    message: result.message,
    data: {
      paymentStatus: result.status,
      orderNumber: result.orderNumber,
      paymentReporting: order.paymentReporting,
      paymentGraceExpiresAt: order.paymentGraceExpiresAt
    }
  });
});

// @desc    Customer confirms package received / delivery completed
// @route   POST /api/orders/:id/confirm-delivery
// @access  Protected or Public with order identifier
const confirmDeliveryCustomer = asyncHandler(async (req, res) => {
  const { id } = req.params;

  let order;
  if (mongoose.Types.ObjectId.isValid(id)) {
    order = await Order.findById(id).populate('user', 'firstName lastName email phone role');
  }
  if (!order) {
    order = await Order.findOne({
      $or: [
        { orderNumber: id },
        { trackingNumber: id }
      ]
    }).populate('user', 'firstName lastName email phone role');
  }

  if (!order) {
    return res.status(404).json({
      success: false,
      message: 'Order not found.'
    });
  }

  // Security check: if req.user exists and is not admin, verify ownership
  if (req.user && req.user.role !== 'admin' && order.user) {
    const orderUserId = order.user._id ? order.user._id.toString() : order.user.toString();
    if (orderUserId !== req.user._id.toString()) {
      return res.status(403).json({
        success: false,
        message: 'You are not authorized to confirm delivery for this order.'
      });
    }
  }

  if (order.orderStatus === 'cancelled') {
    return res.status(400).json({
      success: false,
      message: 'This order was cancelled and cannot be marked as delivered.'
    });
  }

  // Already confirmed
  if (order.fulfillmentStatus === 'delivered' && order.customerDeliveredConfirmed) {
    return res.json({
      success: true,
      message: 'Package arrival was already confirmed. Thank you!',
      data: order
    });
  }

  // Update order delivery status
  order.fulfillmentStatus = 'delivered';
  order.customerDeliveredConfirmed = true;
  order.customerDeliveredConfirmedAt = new Date();

  // Audit trail
  order.orderEvents.push({
    status: 'DELIVERED',
    note: 'Delivery confirmed received by customer.',
    user: req.user?._id || order.user?._id || undefined,
    timestamp: new Date()
  });

  const city = order.shippingAddress?.city || 'Delivery Address';
  order.trackingHistory.push({
    status: 'delivered',
    location: city,
    message: 'Package arrived & verified received by customer.',
    timestamp: new Date()
  });

  await order.save();

  // Broadcast real-time delivery update
  broadcastOrderUpdate(order);

  // Trigger admin email alert
  try {
    sendCustomerDeliveryConfirmationAdminAlert(order).catch(console.error);
  } catch (alertErr) {
    console.error('❌ Failed to trigger delivery confirmation admin alert:', alertErr.message);
  }

  res.json({
    success: true,
    message: 'Thank you for confirming! We hope you love your coffee.',
    data: {
      _id: order._id,
      orderNumber: order.orderNumber,
      trackingNumber: order.trackingNumber,
      fulfillmentStatus: order.fulfillmentStatus,
      customerDeliveredConfirmed: order.customerDeliveredConfirmed,
      customerDeliveredConfirmedAt: order.customerDeliveredConfirmedAt
    }
  });
});

// @desc    Download Official Digital Payment Receipt (PDF)
// @route   GET /api/orders/:id/receipt
// @access  Protected (Order Customer or Admin)
const downloadOrderReceipt = asyncHandler(async (req, res) => {
  const { id } = req.params;

  let order;
  if (mongoose.Types.ObjectId.isValid(id)) {
    order = await Order.findById(id).populate('user', 'firstName lastName email');
  }
  if (!order) {
    order = await Order.findOne({ orderNumber: id }).populate('user', 'firstName lastName email');
  }

  if (!order) {
    return res.status(404).json({
      success: false,
      message: 'Order not found.'
    });
  }

  // Security check: Must be the customer (via session, accessToken, or account) OR an admin
  const isOwner = req.user && order.user && order.user._id.toString() === req.user._id.toString();
  const isAdmin = req.user && (req.user.role === 'admin' || req.user.role === 'super-admin');
  const isAuthorized = isOwner || isAdmin || canAccessOrder(order, req);

  if (!isAuthorized) {
    return res.status(403).json({
      success: false,
      message: 'Unauthorized: You do not have permission to view or download this payment receipt.'
    });
  }

  // Verification check: Receipt is issued once payment is confirmed
  const isPaid = order.paymentStatus === 'paid' || order.paymentStatus === 'partially_paid' || Boolean(order.receipt?.receiptNumber);

  if (!isPaid) {
    return res.status(400).json({
      success: false,
      message: 'Payment receipt is only generated after payment is confirmed.'
    });
  }

  // Ensure official REC-... receipt number before PDF generation (never an M-Pesa code)
  const { cleanReceiptNo, transactionRef } = resolveReceiptIdentifiers(order);
  if (!order.receipt || order.receipt.receiptNumber !== cleanReceiptNo) {
    if (!order.transactionId && transactionRef) {
      order.transactionId = transactionRef;
    }
    order.receipt = {
      ...(order.receipt || {}),
      receiptNumber: cleanReceiptNo,
      issueDate: order.receipt?.issueDate || new Date(),
      paymentType: order.receipt?.paymentType || 'full',
      amountReceived: order.receipt?.amountReceived || order.totalPaid || order.total,
      outstandingBalance: 0,
      generatedAt: order.receipt?.generatedAt || new Date()
    };
    try { await order.save(); } catch (_) { }
  }

  await generateReceiptPDF(order, res);
});

// @desc    Validate Cart Items and Stock Server-Side
// @route   POST /api/orders/validate-cart
// @access  Public
const validateCart = asyncHandler(async (req, res) => {
  const { items } = req.body;

  if (!items || !Array.isArray(items) || items.length === 0) {
    return res.json({
      success: true,
      isValid: true,
      hasIssues: false,
      items: [],
      subtotal: 0
    });
  }

  let serverSubtotal = 0;
  let hasIssues = false;
  const validatedItems = [];

  for (const item of items) {
    const product = await Product.findById(item.product || item._id);

    if (!product || product.status === 'archived') {
      hasIssues = true;
      validatedItems.push({
        ...item,
        isUnavailable: true,
        availableStock: 0,
        issueMessage: `"${item.name || 'Item'}" is no longer available.`
      });
      continue;
    }

    const availableStock = product.availableStock !== undefined ? product.availableStock : (product.inventory?.quantity || 0);
    const sizeConfig = product.sizes?.find(s => s.size === item.size);
    const currentPrice = sizeConfig?.price || product.price || item.price;
    const requestedQuantity = parseInt(item.quantity) || 1;

    let isOutOfStock = false;
    let isLowStock = false;
    let priceChanged = false;
    let issueMessage = null;

    if (availableStock <= 0 || product.inStock === false) {
      isOutOfStock = true;
      hasIssues = true;
      issueMessage = `"${product.name}" is currently out of stock.`;

      try {
        const { createAlert } = await import('../models/AdminAlert.js');
        await createAlert(
          'warning',
          'low_stock',
          `🚨 Out of Stock Cart Removal: Item "${product.name}" is out of stock (Available: ${availableStock}) and was auto-purged from customer cart.`,
          { productId: product._id }
        );
      } catch (err) {
        console.warn('AdminAlert cart validation warning:', err.message);
      }
    } else if (availableStock < requestedQuantity) {
      isLowStock = true;
      hasIssues = true;
      issueMessage = `Only ${availableStock} left in stock for "${product.name}".`;
    }

    if (item.price && Math.abs(item.price - currentPrice) > 0.01) {
      priceChanged = true;
      issueMessage = `Price for "${product.name}" updated to KSh ${currentPrice.toLocaleString()}.`;
    }

    const itemTotal = currentPrice * (isOutOfStock ? 0 : requestedQuantity);
    if (!isOutOfStock) {
      serverSubtotal += itemTotal;
    }

    validatedItems.push({
      product: product._id,
      name: product.name,
      image: product.images?.[0]?.url || item.image || '/default-product.jpg',
      size: item.size || 'Standard',
      price: currentPrice,
      quantity: requestedQuantity,
      availableStock,
      isOutOfStock,
      isLowStock,
      priceChanged,
      issueMessage,
      itemTotal
    });
  }

  res.json({
    success: true,
    isValid: !hasIssues,
    hasIssues,
    items: validatedItems,
    subtotal: serverSubtotal
  });
});

export {
  createOrder,
  getUserOrders,
  getOrderById,
  getOrders,
  updateOrderStatus,
  calculateShippingCost,
  logAbandonedCheckout,
  getAbandonedCheckouts,
  generateOrderInvoice,
  validateCoupon,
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
  streamOrderUpdates,
  formatSafeOrderData
};
