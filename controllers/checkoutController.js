import asyncHandler from 'express-async-handler';
import mongoose from 'mongoose';
import Order from '../models/Order.js';
import Product from '../models/Product.js';
import Settings from '../models/Settings.js';
import User from '../models/User.js';
import CheckoutDraft from '../models/CheckoutDraft.js';
import crypto from 'crypto';
import { mutateStoreCredit, mutateLoyaltyPoints } from './authController.js';
import { computeTotals, PricingError } from '../services/pricingService.js';
import { ensureGuestCartToken, getCart as getRedisCart, hashToken } from '../services/cartService.js';
import { formatMpesaPhoneNumber } from '../utils/mpesaUtils.js';
import { sanitizeObject, sanitizeEmail } from '../utils/inputSanitizer.js';
import { recordFunnelEvent } from './funnelController.js';

const getIdentityFromReq = (req, res) => {
  const userId = req.user?._id;
  const guestToken = req.guest?.token || req.cookies?.guest_token || ensureGuestCartToken(req, res);
  return {
    userId,
    guestToken,
    guestTokenHash: hashToken(guestToken)
  };
};

// @desc    Validate checkout details & compute server-authoritative totals
// @route   PUT /api/checkout/details
// @access  Public (optionalAuth)
export const validateCheckoutDetails = asyncHandler(async (req, res) => {
  const identity = getIdentityFromReq(req, res);
  const body = sanitizeObject(req.body || {});
  const {
    phone = '',
    name = '',
    county = '',
    subCounty = '',
    town = '',
    address = '',
    email = '',
    promoCode = '',
    clientDisplayedTotal = null,
    sessionId = null
  } = body;

  const fieldErrors = {};
  let normalizedPhone = null;
  if (phone && String(phone).trim() !== '' && String(phone).trim() !== '+254') {
    try {
      normalizedPhone = formatMpesaPhoneNumber(String(phone));
    } catch (err) {
      fieldErrors.phone = err.message;
    }
  } else if (body.validateAll) {
    fieldErrors.phone = 'Enter a valid Kenyan M-Pesa phone number.';
  }

  if (body.validateAll) {
    if (!String(name || '').trim() || String(name).trim().length < 2) {
      fieldErrors.name = 'Enter your full name.';
    }
    if (!String(county || '').trim()) {
      fieldErrors.county = 'Choose a delivery county.';
    }
    if (!String(subCounty || '').trim()) {
      fieldErrors.subCounty = 'Choose a sub-county.';
    }
    if (!String(town || '').trim()) {
      fieldErrors.town = 'Choose a town.';
    }
    if (email && String(email).trim() && !sanitizeEmail(email)) {
      fieldErrors.email = 'Enter a valid email address or leave it blank.';
    }
  }

  // Load items from server cart if not explicitly passed, or normalize passed items
  let rawCartItems = Array.isArray(req.body?.items) && req.body.items.length > 0
    ? req.body.items
    : null;

  if (!rawCartItems) {
    const serverCart = await getRedisCart({
      userId: identity.userId,
      guestToken: identity.guestToken
    });
    rawCartItems = serverCart.items || [];
  }

  try {
    const totals = await computeTotals({
      cartItems: rawCartItems,
      county: String(county || '').trim(),
      subCounty: String(subCounty || '').trim(),
      town: String(town || '').trim(),
      promoCode: String(promoCode || '').trim(),
      clientDisplayedTotal
    });

    const isFormComplete = Boolean(
      normalizedPhone &&
      String(name || '').trim().length >= 2 &&
      String(county || '').trim() &&
      String(subCounty || '').trim() &&
      String(town || '').trim() &&
      Object.keys(fieldErrors).length === 0
    );

    if (isFormComplete && sessionId) {
      await recordFunnelEvent({ sessionId, event: 'details_completed' });
    }

    return res.status(200).json({
      success: Object.keys(fieldErrors).length === 0,
      valid: isFormComplete,
      errors: fieldErrors,
      contact: {
        name: String(name || '').trim(),
        phone: normalizedPhone,
        email: email ? sanitizeEmail(email) : ''
      },
      shipping: {
        county: String(county || '').trim(),
        subCounty: String(subCounty || '').trim(),
        town: String(town || '').trim(),
        address: String(address || '').trim()
      },
      ...totals,
      data: {
        valid: isFormComplete,
        errors: fieldErrors,
        ...totals
      }
    });
  } catch (error) {
    if (error instanceof PricingError) {
      return res.status(error.statusCode || 400).json({
        success: false,
        code: error.code,
        message: error.message,
        details: error.details,
        errors: fieldErrors
      });
    }
    throw error;
  }
});

// @desc    Save or update guest CheckoutDraft (storage only; requires valid phone)
// @route   PUT /api/checkout/draft
// @access  Public (optionalAuth)
export const saveCheckoutDraft = asyncHandler(async (req, res) => {
  const identity = getIdentityFromReq(req, res);
  if (!identity.guestTokenHash) {
    return res.status(401).json({
      success: false,
      message: 'Guest session is required to save a checkout draft.'
    });
  }

  const body = sanitizeObject(req.body || {});
  let normalizedPhone;
  try {
    normalizedPhone = formatMpesaPhoneNumber(String(body.phone || ''));
  } catch (err) {
    return res.status(400).json({
      success: false,
      code: 'INVALID_PHONE',
      message: err.message
    });
  }

  const contactConsent = body.contactConsent === true;
  const update = {
    guestTokenHash: identity.guestTokenHash,
    phone: normalizedPhone,
    name: String(body.name || '').trim().slice(0, 120),
    county: String(body.county || '').trim().slice(0, 80),
    subCounty: String(body.subCounty || '').trim().slice(0, 100),
    town: String(body.town || '').trim().slice(0, 120),
    address: String(body.address || '').trim().slice(0, 300),
    contactConsent,
    updatedAt: new Date()
  };

  const draft = await CheckoutDraft.findOneAndUpdate(
    { guestTokenHash: identity.guestTokenHash },
    { $set: update },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  ).lean();

  return res.status(200).json({
    success: true,
    data: {
      phone: draft.phone,
      name: draft.name,
      county: draft.county,
      subCounty: draft.subCounty || '',
      town: draft.town,
      address: draft.address,
      contactConsent: Boolean(draft.contactConsent),
      updatedAt: draft.updatedAt
    }
  });
});

// @desc    Get saved CheckoutDraft for current guest session
// @route   GET /api/checkout/draft
// @access  Public (optionalAuth)
export const getCheckoutDraft = asyncHandler(async (req, res) => {
  const identity = getIdentityFromReq(req, res);
  if (!identity.guestTokenHash) {
    return res.status(200).json({ success: true, data: null });
  }
  const draft = await CheckoutDraft.findOne({ guestTokenHash: identity.guestTokenHash })
    .select('phone name county subCounty town address contactConsent updatedAt -_id')
    .lean();

  return res.status(200).json({
    success: true,
    data: draft || null
  });
});

// Security validation for checkout window
const validateSecurityToken = (req, res, next) => {
  const { securityToken, timestamp } = req.body;
  if (Date.now() - timestamp > 300000) {
    return res.status(419).json({
      success: false,
      message: 'Session expired. Please refresh and try again.'
    });
  }
  if (!securityToken || securityToken.length < 10) {
    return res.status(400).json({
      success: false,
      message: 'Invalid security token'
    });
  }
  next();
};

// @desc    Create new order with transactional safety
// @route   POST /api/checkout/order
// @access  Private
export const createOrder = [
  validateSecurityToken,
  asyncHandler(async (req, res) => {
    const {
      items,
      shippingInfo,
      paymentMethod,
      subtotal,
      deliveryFee,
      total,
      mpesaPhone,
      securityToken,
      applyStoreCredit,
      storeCreditAmount = 0,
      redeemPoints,
      pointsToRedeem = 0
    } = req.body;

    // 1. Validate required fields
    if (!items || !Array.isArray(items) || items.length === 0) {
      res.status(400);
      throw new Error('Order items are required');
    }

    // 2. Validate landmark field for Kenyan addresses
    if (!shippingInfo || !shippingInfo.landmark || shippingInfo.landmark.trim().length < 10) {
      res.status(400);
      throw new Error('Landmark description is required and must be at least 10 characters for Kenyan deliveries.');
    }

    // 3. Look up delivery rate based on county/region
    const settings = await Settings.getSettings();
    const rates = settings.deliveryRates || [];
    const regionName = shippingInfo.county || shippingInfo.region || 'Other';
    const rateConfig = rates.find(r => r.region.toLowerCase() === regionName.toLowerCase()) || 
                       rates.find(r => r.region.toLowerCase() === 'other');
    
    const expectedDeliveryFee = rateConfig ? rateConfig.feeKES : 500;
    const estimatedDeliveryDays = rateConfig ? rateConfig.estimatedDays : 5;

    // Start database session for atomicity
    const session = await mongoose.startSession();
    try {
      session.startTransaction();

      // 4. Validate and calculate item totals & stock checks
      let calculatedSubtotal = 0;
      const orderItems = [];

      for (const item of items) {
        const product = await Product.findById(item.productId || item._id).session(session);
        if (!product) {
          throw new Error(`Product ${item.name || 'Unknown'} not found`);
        }

        const physicalStock = product.inventory?.physicalStock || 0;
        const reservedStock = product.inventory?.reservedStock || 0;
        const availableStock = physicalStock - reservedStock;

        if (availableStock < item.quantity) {
          throw new Error(`Insufficient stock for ${product.name}. Only ${availableStock} available.`);
        }

        calculatedSubtotal += product.price * item.quantity;
        orderItems.push({
          product: product._id,
          name: product.name,
          quantity: item.quantity,
          price: product.price,
          size: item.size || '250g',
          image: product.images?.[0]?.url || product.image
        });

        // Reserve stock atomically
        product.inventory.reservedStock = (product.inventory.reservedStock || 0) + item.quantity;
        await product.save({ session });
      }

      // 5. Calculate discounts (Store credit and Loyalty redemptions)
      let storeCreditApplied = 0;
      let pointsDiscountApplied = 0;

      // Handle loyalty points redemption (100 points = KES 10)
      if (redeemPoints && pointsToRedeem > 0) {
        const user = await User.findById(req.user._id).session(session);
        if (user.loyaltyPoints < pointsToRedeem) {
          throw new Error('Insufficient loyalty points balance');
        }
        pointsDiscountApplied = Math.floor(pointsToRedeem / 10);
      }

      // Handle store credit
      if (applyStoreCredit && storeCreditAmount > 0) {
        const user = await User.findById(req.user._id).session(session);
        if (user.storeCreditBalance < storeCreditAmount) {
          throw new Error('Insufficient store credit balance');
        }
        storeCreditApplied = storeCreditAmount;
      }

      const rawTotal = calculatedSubtotal + expectedDeliveryFee - pointsDiscountApplied - storeCreditApplied;
      const finalTotal = Math.max(0, rawTotal);

      // Verify total match
      if (Math.abs(finalTotal - total) > 5) {
        throw new Error(`Order total validation failed. Expected KSh ${finalTotal}, received KSh ${total}`);
      }

      // 6. Generate compact unique order number (e.g. RF-2841) and tracking number with collision check
      let orderNumber = `RF-${Math.floor(1000 + Math.random() * 9000)}`;
      for (let i = 0; i < 5; i++) {
        const exists = await Order.exists({ orderNumber });
        if (!exists) break;
        orderNumber = `RF-${Math.floor(1000 + Math.random() * 9000)}`;
      }

      let trackingNumber = Math.floor(1000 + Math.random() * 9000).toString();
      for (let i = 0; i < 5; i++) {
        const exists = await Order.exists({ trackingNumber, orderStatus: { $ne: 'cancelled' }, fulfillmentStatus: { $ne: 'delivered' } });
        if (!exists) break;
        trackingNumber = Math.floor(1000 + Math.random() * 9000).toString();
      }

      // Create the order document
      const order = new Order({
        user: req.user._id,
        orderNumber,
        trackingNumber,
        items: orderItems,
        shippingAddress: {
          name: shippingInfo.name || `${req.user.firstName} ${req.user.lastName}`,
          phone: shippingInfo.phone || req.user.phone || '',
          address: shippingInfo.address || '',
          city: shippingInfo.city || '',
          county: regionName,
          town: shippingInfo.town || '',
          postalCode: shippingInfo.postalCode || '',
          landmark: shippingInfo.landmark
        },
        subtotal: calculatedSubtotal,
        deliveryFee: expectedDeliveryFee,
        countyDeliveryRate: expectedDeliveryFee,
        estimatedDeliveryDays,
        total: finalTotal,
        paymentMethod,
        transactionId: paymentMethod === 'mpesa' ? '' : undefined,
        paymentStatus: finalTotal === 0 ? 'paid' : 'pending',
        fulfillmentStatus: 'unfulfilled',
        orderEvents: [{
          status: 'ORDER_CREATED',
          note: `Order initiated by customer. Total: KSh ${finalTotal}. Delivery fee: KSh ${expectedDeliveryFee}.`,
          user: req.user._id
        }]
      });

      const savedOrder = await order.save({ session });

      // Apply credit debit atomically if applicable
      if (storeCreditApplied > 0) {
        await mutateStoreCredit(
          req.user._id,
          -storeCreditApplied,
          'spent_checkout',
          { note: `Applied to order #${orderNumber}`, orderId: savedOrder._id },
          session
        );
      }

      // Apply points debit atomically if applicable
      if (pointsDiscountApplied > 0) {
        await mutateLoyaltyPoints(
          req.user._id,
          -pointsToRedeem,
          'spent_redemption',
          { orderId: savedOrder._id },
          session
        );
      }

      await session.commitTransaction();
      session.endSession();

      res.status(201).json({
        success: true,
        message: 'Order created successfully',
        data: savedOrder,
        orderId: savedOrder._id,
        orderNumber: savedOrder.orderNumber
      });

    } catch (error) {
      await session.abortTransaction();
      session.endSession();
      console.error('Checkout transaction aborted:', error);
      res.status(400).json({
        success: false,
        message: error.message || 'Error processing checkout transaction'
      });
    }
  })
];

// @desc    Get user orders with pagination
// @route   GET /api/checkout/orders
// @access  Private
export const getUserOrders = asyncHandler(async (req, res) => {
  const page = parseInt(req.query.page, 10) || 1;
  const limit = parseInt(req.query.limit, 10) || 10;
  const skip = (page - 1) * limit;

  const userEmails = [req.user.email].filter(Boolean).map(e => e.trim().toLowerCase());
  const userPhones = [req.user.phone].filter(Boolean).map(p => p.trim());

  const userConditions = [{ user: req.user._id }];
  if (userEmails.length > 0) {
    userConditions.push({ 'shippingAddress.email': { $in: userEmails.map(e => new RegExp(`^${e}$`, 'i')) } });
  }
  if (userPhones.length > 0) {
    userConditions.push({ 'shippingAddress.phone': { $in: userPhones } });
  }
  const userFilter = userConditions.length === 1 ? userConditions[0] : { $or: userConditions };

  const orders = await Order.find(userFilter)
    .sort({ createdAt: -1 })
    .limit(limit)
    .skip(skip)
    .populate('items.product', 'name images price');

  const total = await Order.countDocuments(userFilter);

  res.json({
    success: true,
    data: orders,
    pagination: {
      page,
      limit,
      total,
      pages: Math.ceil(total / limit)
    }
  });
});