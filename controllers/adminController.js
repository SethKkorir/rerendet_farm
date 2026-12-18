// controllers/adminController.js - COMPLETELY REWRITTEN WITH FORM DATA FIXES
import asyncHandler from 'express-async-handler';
import moment from 'moment';
import Order from '../models/Order.js';
import Product from '../models/Product.js';
import User from '../models/User.js';
import Category from '../models/Category.js';
import Contact from '../models/Contact.js';
import Settings from '../models/Settings.js';
import { logActivity } from '../utils/activityLogger.js';
import ActivityLog from '../models/ActivityLog.js'; // For fetching logs later
import { verifyManualPaymentReport, rejectManualPaymentReport } from '../services/paybillLedgerService.js';
import VerifiedPayment from '../models/VerifiedPayment.js';
import MpesaCallback from '../models/MpesaCallback.js';
import PaymentTransaction from '../models/PaymentTransaction.js';
import mongoose from 'mongoose';
import { broadcastOrderUpdate } from '../utils/orderEvents.js';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import sendEmail from '../utils/sendEmail.js';
import { can, isSuperAdminRole, normalizeRole, ROLES } from '../config/permissionsConfig.js';
import { getSecurityAlertEmail } from '../utils/emailTemplates.js';
import { getMaintenanceEmail, getMaintenanceResolvedEmail, getOrderStatusEmail, getResetPasswordEmail, getPaymentConfirmedWithReceiptEmail, getPartialPaymentReceivedCustomerEmail, getOrderRefundedEmail } from '../utils/emailTemplates.js';
import { sendPaymentConfirmedAdminAlert, sendPartialPaymentAdminAlert } from '../utils/adminNotificationService.js';
import { generateReceiptPDF, generateReceiptNumber, resolveReceiptIdentifiers } from '../utils/receiptGenerator.js';
import nodemailer from 'nodemailer';
import axios from 'axios';
import { invalidateCatalog, redisClient, isRedisConnected } from '../config/redis.js';
import { emailQueue, subscriptionQueue, retryQueue } from '../queues/index.js';
import SystemHealthLog from '../models/SystemHealthLog.js';
import PasswordRecovery from '../models/PasswordRecovery.js';
import CustomerSession from '../models/CustomerSession.js';
import { checkAdminRecoveryLimits } from '../services/recoveryRateLimiter.js';
// Optimization: Simple in-memory cache for dashboard stats
let statsCache = {
  data: null,
  lastUpdated: 0,
  ttl: 5 * 60 * 1000 // 5 minutes
};

// @desc    Get dashboard statistics
// @route   GET /api/admin/dashboard/stats
// @access  Private/Admin
const getDashboardStats = asyncHandler(async (req, res) => {
  const { timeframe = '30d', force = false } = req.query;
  
  // Return cached data if available and not expired
  if (!force && statsCache.data && (Date.now() - statsCache.lastUpdated < statsCache.ttl)) {
    return res.json({
      success: true,
      data: statsCache.data,
      cached: true,
      lastUpdated: new Date(statsCache.lastUpdated)
    });
  }

  const today = new Date();
  const startOfToday = new Date(new Date().setHours(0, 0, 0, 0));
  const startOfMonth = new Date(today.getFullYear(), today.getMonth(), 1);

  let startDate;
  switch (timeframe) {
    case '7d':
      startDate = new Date(new Date().setDate(today.getDate() - 7));
      break;
    case '90d':
      startDate = new Date(new Date().setDate(today.getDate() - 90));
      break;
    case '1y':
      startDate = new Date(new Date().setFullYear(today.getFullYear() - 1));
      break;
    case 'all':
      startDate = new Date(0); // Beginning of time
      break;
    case '30d':
    default:
      startDate = new Date(new Date().setDate(today.getDate() - 30));
  }

  const [
    totalOrders,
    totalRawCarts,
    totalProducts,
    totalUsers,
    totalRevenueResult,
    todayOrders,
    todayRevenueResult,
    recentOrders,
    lowStockProducts,
    pendingCount,
    newUsersThisMonth,
    shippedOrders
  ] = await Promise.all([
    Order.countDocuments({ paymentStatus: 'paid' }).lean(),
    Order.countDocuments().lean(),
    Product.countDocuments({ isActive: true }).lean(),
    User.countDocuments({ userType: 'customer' }).lean(),
    Order.aggregate([
      { $match: { paymentStatus: 'paid' } },
      { $group: { _id: null, total: { $sum: '$total' } } }
    ]),
    Order.countDocuments({ paymentStatus: 'paid', createdAt: { $gte: startOfToday } }).lean(),
    Order.aggregate([
      {
        $match: {
          paymentStatus: 'paid',
          createdAt: { $gte: startOfToday }
        }
      },
      { $group: { _id: null, total: { $sum: '$total' } } }
    ]),
    Order.find()
      .populate('user', 'firstName lastName email')
      .sort({ createdAt: -1 })
      .limit(5)
      .lean(),
    Product.find({
      isActive: true,
      $or: [
        { 'inventory.stock': { $lte: 10 } },
        { stock: { $lte: 10 } }
      ]
    }).limit(10).lean(),
    Order.countDocuments({ paymentStatus: 'pending' }).lean(),
    User.countDocuments({ userType: 'customer', createdAt: { $gte: startOfMonth } }).lean(),
    Order.countDocuments({ fulfillmentStatus: 'shipped' }).lean()
  ]);

  const totalRevenue = totalRevenueResult[0]?.total || 0;
  const todayRevenue = todayRevenueResult[0]?.total || 0;

  const resultData = {
    overview: {
      totalOrders,
      totalRawCarts,
      totalProducts,
      totalUsers,
      totalRevenue,
      todayOrders,
      todayRevenue,
      pendingOrders: pendingCount,
      newUsersThisMonth,
      shippedOrders
    },
    recentOrders,
    lowStockProducts
  };

  // Update cache
  statsCache = {
    data: resultData,
    lastUpdated: Date.now(),
    ttl: 5 * 60 * 1000
  };

  res.json({
    success: true,
    data: resultData
  });
});

// @desc    Get all orders
// @route   GET /api/admin/orders
// @access  Private/Admin
const getOrders = asyncHandler(async (req, res) => {
  const {
    page = 1,
    limit = 10,
    paymentStatus,
    fulfillmentStatus,
    status, // Support legacy/backward compat if needed
    search,
    startDate,
    endDate
  } = req.query;

  const skip = (parseInt(page) - 1) * parseInt(limit);

  let filter = {};

  // 1. Fulfillment Status Filter
  const effectiveFulfillmentStatus = fulfillmentStatus || status;
  if (effectiveFulfillmentStatus && effectiveFulfillmentStatus !== 'all') {
    if (effectiveFulfillmentStatus === 'active') {
      filter.fulfillmentStatus = { $nin: ['delivered', 'returned'] };
      filter.orderStatus = { $ne: 'cancelled' };
    } else if (effectiveFulfillmentStatus === 'awaiting_payment') {
      filter.paymentMethod = 'paybill';
      filter.paymentStatus = { $in: ['pending', 'partially_paid'] };
    } else if (effectiveFulfillmentStatus === 'payment_queue' || effectiveFulfillmentStatus === 'awaiting_verification') {
      filter.paymentMethod = 'paybill';
      filter.paymentStatus = { $in: ['payment_reported', 'pending', 'partially_paid'] };
      filter.orderStatus = { $ne: 'cancelled' };
    } else {
      filter.fulfillmentStatus = effectiveFulfillmentStatus;
    }
  }

  // 2. Payment Status Filter
  if (paymentStatus && paymentStatus !== 'all') {
    if (paymentStatus === 'awaiting_payment') {
      filter.paymentMethod = 'paybill';
      filter.paymentStatus = { $in: ['pending', 'partially_paid'] };
    } else if (paymentStatus === 'payment_queue' || paymentStatus === 'awaiting_verification') {
      filter.paymentMethod = 'paybill';
      filter.paymentStatus = { $in: ['payment_reported', 'pending', 'partially_paid'] };
      filter.orderStatus = { $ne: 'cancelled' };
    } else {
      filter.paymentStatus = paymentStatus;
    }
  }

  // 3. Date Range Filter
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
    // Remove if empty
    if (Object.keys(filter.createdAt).length === 0) delete filter.createdAt;
  }

  // 4. Search Filter (Order #, Name, Email, Phone, Tracking #)
  if (search) {
    filter.$or = [
      { orderNumber: { $regex: search, $options: 'i' } },
      { trackingNumber: { $regex: search, $options: 'i' } },
      { 'contact.name': { $regex: search, $options: 'i' } },
      { 'contact.phone': { $regex: search, $options: 'i' } },
      { 'contact.email': { $regex: search, $options: 'i' } },
      { 'shippingAddress.name': { $regex: search, $options: 'i' } },
      { 'shippingAddress.firstName': { $regex: search, $options: 'i' } },
      { 'shippingAddress.lastName': { $regex: search, $options: 'i' } },
      { 'shippingAddress.email': { $regex: search, $options: 'i' } },
      { 'shippingAddress.phone': { $regex: search, $options: 'i' } }
    ];
  }

  const isPaymentQueue = effectiveFulfillmentStatus === 'payment_queue' ||
    effectiveFulfillmentStatus === 'awaiting_verification' ||
    paymentStatus === 'payment_queue' ||
    paymentStatus === 'awaiting_verification';

  const sortCriteria = isPaymentQueue
    ? { 'paymentReporting.reported': -1, createdAt: -1 }
    : { createdAt: -1 };

  try {
    const [orders, total, awaitingPaymentCount, paymentReportedCount, partiallyPaidCount, paidCount, awaitingPrepCount] = await Promise.all([
      Order.find(filter)
        .populate('user', 'firstName lastName email phone')
        .sort(sortCriteria)
        .skip(skip)
        .limit(parseInt(limit)),
      Order.countDocuments(filter),
      Order.countDocuments({
        paymentMethod: 'paybill',
        paymentStatus: 'pending',
        'paymentReporting.reported': { $ne: true },
        orderStatus: { $ne: 'cancelled' }
      }),
      Order.countDocuments({
        paymentMethod: 'paybill',
        orderStatus: { $ne: 'cancelled' },
        $or: [
          { paymentStatus: 'payment_reported' },
          { 'paymentReporting.reported': true, paymentStatus: { $in: ['pending', 'partially_paid'] } }
        ]
      }),
      Order.countDocuments({
        paymentMethod: 'paybill',
        paymentStatus: 'partially_paid',
        orderStatus: { $ne: 'cancelled' }
      }),
      Order.countDocuments({
        paymentStatus: 'paid',
        orderStatus: { $ne: 'cancelled' }
      }),
      Order.countDocuments({
        fulfillmentStatus: 'unfulfilled',
        orderStatus: { $ne: 'cancelled' },
        $or: [
          { paymentStatus: 'paid' },
          { paymentMethod: 'cod' }
        ]
      })
    ]);

    res.json({
      success: true,
      data: {
        orders,
        counts: {
          awaitingPayment: awaitingPaymentCount,
          paymentReported: paymentReportedCount,
          partiallyPaid: partiallyPaidCount,
          paid: paidCount,
          awaitingPrep: awaitingPrepCount
        },
        pagination: {
          current: parseInt(page),
          page: parseInt(page),
          pages: Math.ceil(total / limit),
          total
        }
      }
    });
  } catch (error) {
    console.error('❌ Fetch Admin Orders Error:', error);
    res.status(500);
    throw new Error('Failed to fetch orders: ' + error.message);
  }
});

// @desc    Get order details
// @route   GET /api/admin/orders/:id
// @access  Private/Admin
const getOrderDetail = asyncHandler(async (req, res) => {
  const order = await Order.findById(req.params.id)
    .populate('user', 'firstName lastName email phone address')
    .populate('items.product');

  if (!order) {
    res.status(404);
    throw new Error('Order not found');
  }

  res.json({
    success: true,
    data: order
  });
});

// @desc    Update order status
// @route   PUT /api/admin/orders/:id/status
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

  // Status Label Map for better UX
  const STATUS_LABELS = {
    unfulfilled: 'Confirmed',
    packed: 'Processing',
    shipped: 'Shipped',
    delivered: 'Delivered',
    returned: 'Returned'
  };

  // Server-Side Transition Validation Matrix
  if (paymentStatus && order.paymentStatus !== paymentStatus) {
    if (order.paymentStatus === 'paid' || order.paymentStatus === 'refunded') {
      res.status(400);
      throw new Error(`Payment is already ${order.paymentStatus} and locked. Use the Refund action to reverse a paid order.`);
    }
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
    // Golden Rule: Don't let an order move to "Roasting" until its payment status is Paid.
    if (['roasting', 'packed', 'shipped', 'out_for_delivery'].includes(fulfillmentStatus)) {
      if (order.paymentStatus !== 'paid') {
        res.status(400);
        throw new Error('Don\'t let an order move to "Roasting" or beyond until its payment status is Paid.');
      }
    }
    if (['shipped', 'out_for_delivery'].includes(fulfillmentStatus) && !String(trackingNumber || '').trim() && !order.trackingNumber) {
      res.status(400);
      throw new Error('A logistics tracking code is required before an order can be shipped or out for delivery.');
    }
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

  const changes = [];

  // Update logic
  if (paymentStatus && order.paymentStatus !== paymentStatus) {
    order.paymentStatus = paymentStatus;
    changes.push(`Payment: ${paymentStatus}`);
    order.orderEvents.push({
      status: 'PAYMENT_UPDATE',
      note: `Payment status changed to ${paymentStatus} by admin`,
      user: req.user._id
    });
  }

  if (fulfillmentStatus && order.fulfillmentStatus !== fulfillmentStatus) {
    order.fulfillmentStatus = fulfillmentStatus;
    const label = STATUS_LABELS[fulfillmentStatus] || fulfillmentStatus;
    changes.push(`Fulfillment: ${label}`);
    order.orderEvents.push({
      status: 'FULFILLMENT_UPDATE',
      note: `Fulfillment status changed to ${label} by admin`,
      user: req.user._id
    });
  }

  if (orderStatus && order.orderStatus !== orderStatus) {
    order.orderStatus = orderStatus;
    changes.push(`Lifecycle: ${orderStatus}`);
    order.orderEvents.push({
      status: 'ORDER_UPDATE',
      note: `Order status changed to ${orderStatus} by admin`,
      user: req.user._id
    });
  }

  if (trackingNumber) order.trackingNumber = trackingNumber;
  if (adminNotes) order.notes = adminNotes;

  if (changes.length > 0) {
    order.statusUpdatedAt = new Date();

    // Legacy tracking history support
    const rawFulfill = fulfillmentStatus || order.fulfillmentStatus;
    const historyStatus = STATUS_LABELS[rawFulfill] || rawFulfill;

    order.trackingHistory.push({
      status: historyStatus.toLowerCase(),
      location: location || '',
      message: message || changes.join('. '),
      timestamp: new Date()
    });

    await order.save();
    await order.populate('user', 'firstName lastName email');

    // Broadcast real-time status update to active customer tracking pages
    broadcastOrderUpdate(order);

    // Send Email
    if ((fulfillmentStatus && ['packed', 'shipped', 'delivered', 'returned'].includes(fulfillmentStatus)) || message) {
      try {
        const recipientEmail = order.contact?.email || order.shippingAddress?.email || order.user?.email;
        const recipientName = order.contact?.name || order.shippingAddress?.firstName || order.user?.firstName || 'there';
        if (!recipientEmail) throw new Error(`No customer email on order #${order.orderNumber}`);

        const settings = await Settings.getSettings();
        const logoUrl = settings?.store?.logo;

        const emailStatus = STATUS_LABELS[rawFulfill] || rawFulfill;
        const emailHtml = getOrderStatusEmail(
          recipientName,
          order.orderNumber,
          emailStatus,
          order.trackingNumber,
          message || `Your order status is now ${emailStatus}.`,
          logoUrl,
          order._id.toString()
        );

        await sendEmail({
          to: recipientEmail,
          subject: `Order Update: ${emailStatus} - #${order.orderNumber}`,
          html: emailHtml
        });
      } catch (err) {
        console.error('❌ Admin Status Email Error:', err.message);
      }
    }

    await logActivity(req, 'ORDER_STATUS_UPDATE', `Updated order #${order.orderNumber}: ${changes.join(', ')}`, order._id);
  }

  res.json({
    success: true,
    message: 'Order status updated successfully',
    data: order
  });
});

// @desc    Get all products - FIXED VERSION
// @route   GET /api/admin/products
// @access  Private/Admin
const getProducts = asyncHandler(async (req, res) => {
  const { page = 1, limit = 10, category, search, lowStock } = req.query;
  const skip = (page - 1) * limit;

  // Start with isActive filter and build from there
  let filter = { isActive: true };

  if (category && category !== 'all') {
    if (mongoose.Types.ObjectId.isValid(category)) {
      filter.categoryId = category;
    } else {
      const cat = await Category.findOne({ slug: category });
      if (cat) {
        filter.categoryId = cat._id;
      } else {
        filter.categoryId = new mongoose.Types.ObjectId();
      }
    }
  }

  if (search) {
    filter.$or = [
      { name: { $regex: search, $options: 'i' } },
      { description: { $regex: search, $options: 'i' } }
    ];
  }

  if (lowStock === 'true') {
    filter['inventory.stock'] = { $lte: 10 };
  }

  const products = await Product.find(filter)
    .populate('categoryId')
    .sort({ createdAt: -1 })
    .skip(skip)
    .limit(parseInt(limit));

  const total = await Product.countDocuments(filter);
  const categories = await Category.find({ isDeleted: { $ne: true } });

  res.json({
    success: true,
    data: {
      products,
      categories: categories.map(c => c.slug),
      pagination: {
        current: parseInt(page),
        pages: Math.ceil(total / limit),
        total
      }
    }
  });
});

// @desc    Create product - COMPLETELY REWRITTEN WITH FORM DATA SUPPORT & NO TRANSACTIONS (Vercel Safe)
// @route   POST /api/admin/products
// @access  Private/Admin
const createProduct = asyncHandler(async (req, res) => {
  // Check if data is coming as FormData with JSON (from frontend)
  let requestBody = { ...req.body };

  if (req.body.data) {
    try {
      const jsonData = JSON.parse(req.body.data);
      requestBody = { ...requestBody, ...jsonData };
    } catch (error) {
      res.status(400);
      throw new Error('Invalid data format');
    }
  }

  const {
    name,
    description,
    sizes,
    category,
    categoryId,
    categoryAttributes,
    roastLevel,
    origin,
    flavorNotes,
    badge,
    compareAtPrice,
    discountBadge,
    material,
    brand,
    capacity,
    inventory,
    tags,
    isFeatured
  } = requestBody;

  // Validate required fields
  if (!name || !description || !sizes) {
    res.status(400);
    throw new Error('Please fill in all required fields: name, description, sizes');
  }

  // Resolve category safely (by ObjectId, slug, name, or auto-fallback)
  let dbCategory = null;
  const rawCat = categoryId || category;
  if (rawCat && mongoose.Types.ObjectId.isValid(rawCat)) {
    dbCategory = await Category.findById(rawCat);
  }
  if (!dbCategory && rawCat) {
    dbCategory = await Category.findOne({
      $or: [
        { slug: String(rawCat).toLowerCase().trim() },
        { name: new RegExp('^' + String(rawCat).trim() + '$', 'i') }
      ]
    });
  }
  if (!dbCategory) {
    dbCategory = await Category.findOne({ isActive: { $ne: false } });
  }
  if (!dbCategory) {
    dbCategory = await Category.create({
      name: 'Coffee Beans',
      slug: 'coffee-beans',
      icon: '☕',
      description: 'Single-origin & blended artisan specialty coffee beans',
      sortOrder: 1,
      isActive: true
    });
  }
  const targetCategoryId = dbCategory._id.toString();

  let parsedCategoryAttributes = {};
  if (categoryAttributes) {
    try {
      if (typeof categoryAttributes === 'string') {
        parsedCategoryAttributes = JSON.parse(categoryAttributes);
      } else if (typeof categoryAttributes === 'object') {
        parsedCategoryAttributes = categoryAttributes;
      }
    } catch (e) {
      res.status(400);
      throw new Error('Invalid categoryAttributes format');
    }
  }

  // Auto-sync dedicated fields into categoryAttributes if needed
  if (roastLevel && !parsedCategoryAttributes.roastLevel) {
    parsedCategoryAttributes.roastLevel = roastLevel.toString().toLowerCase();
  }
  if (origin && !parsedCategoryAttributes.origin) {
    parsedCategoryAttributes.origin = origin.toString().trim();
  }
  if (!parsedCategoryAttributes.packageWeight && Array.isArray(sizes) && sizes[0]?.size) {
    parsedCategoryAttributes.packageWeight = sizes[0].size;
  }

  // Validate required properties in category's attributeSchema
  const missingAttributes = [];
  for (const attr of dbCategory.attributeSchema) {
    const val = parsedCategoryAttributes[attr.key];
    if (attr.required && (val === undefined || val === null || val === '')) {
      missingAttributes.push(attr.label || attr.key);
    }
  }

  if (missingAttributes.length > 0) {
    return res.status(400).json({
      success: false,
      message: `Validation failed: Missing required category attributes: ${missingAttributes.join(', ')}`,
      missingAttributes
    });
  }

  // Parse sizes - handle both string and array formats
  let parsedSizes;
  try {
    if (typeof sizes === 'string') {
      parsedSizes = JSON.parse(sizes);
    } else if (Array.isArray(sizes)) {
      parsedSizes = sizes;
    } else {
      throw new Error('Invalid sizes format');
    }
  } catch (error) {
    res.status(400);
    throw new Error('Invalid sizes format: ' + error.message);
  }

  // Validate sizes have valid prices
  const validatedSizes = parsedSizes.map((size, index) => {
    const price = parseFloat(size.price);
    if (isNaN(price) || price <= 0) {
      throw new Error(`Invalid price for size ${size.size} at position ${index + 1}`);
    }
    const origPrice = size.originalPrice !== undefined && size.originalPrice !== null && size.originalPrice !== ''
      ? parseFloat(size.originalPrice)
      : null;
    return {
      size: size.size,
      price: price,
      originalPrice: (origPrice && !isNaN(origPrice) && origPrice > 0) ? origPrice : null
    };
  });

  // Handle images from uploaded files
  const images = req.files ? req.files.map(file => ({
    public_id: file.filename,
    url: file.path
  })) : [];

  // Parse and validate inventory
  let stock = 0;
  let lowStockAlert = 5;

  if (inventory) {
    try {
      let parsedInventory = inventory;
      if (typeof inventory === 'string') {
        parsedInventory = JSON.parse(inventory);
      }
      if (typeof parsedInventory === 'object' && parsedInventory !== null) {
        const rawStock = parsedInventory.physicalStock !== undefined ? parsedInventory.physicalStock : parsedInventory.stock;
        stock = parseInt(rawStock, 10);
        if (isNaN(stock)) stock = 0;

        const rawThreshold = parsedInventory.lowStockThreshold !== undefined ? parsedInventory.lowStockThreshold : parsedInventory.lowStockAlert;
        lowStockAlert = parseInt(rawThreshold, 10);
        if (isNaN(lowStockAlert)) lowStockAlert = 5;
      } else {
        stock = parseInt(inventory, 10) || 0;
      }
    } catch (e) {
      // If it's not JSON, try parsing it as a simple number (old behavior)
      stock = parseInt(inventory, 10) || 0;
    }
  }

  // Also check top-level requestBody.stock if passed directly
  if (stock === 0 && requestBody.stock !== undefined) {
    const directStock = parseInt(requestBody.stock, 10);
    if (!isNaN(directStock) && directStock > 0) stock = directStock;
  }

  if (isNaN(stock) || stock < 0) {
    res.status(400);
    throw new Error('Invalid stock quantity');
  }

  // Parse flavor notes
  let parsedFlavorNotes = [];
  if (flavorNotes) {
    try {
      if (typeof flavorNotes === 'string') {
        // Try parsing as JSON first (if sent as JSON.stringify)
        if (flavorNotes.startsWith('[') || flavorNotes.startsWith('{')) {
          parsedFlavorNotes = JSON.parse(flavorNotes);
        } else {
          // Fallback to comma-separated string
          parsedFlavorNotes = flavorNotes.split(',').map(note => note.trim()).filter(note => note);
        }
      } else if (Array.isArray(flavorNotes)) {
        parsedFlavorNotes = flavorNotes;
      }
    } catch (e) {
      // Final fallback
      parsedFlavorNotes = typeof flavorNotes === 'string' ?
        flavorNotes.split(',').map(note => note.trim()).filter(note => note) : [];
    }
  }

  // Parse tags
  let parsedTags = [];
  if (tags) {
    try {
      if (typeof tags === 'string') {
        if (tags.startsWith('[') || tags.startsWith('{')) {
          parsedTags = JSON.parse(tags);
        } else {
          parsedTags = tags.split(',').map(tag => tag.trim()).filter(tag => tag);
        }
      } else if (Array.isArray(tags)) {
        parsedTags = tags;
      }
    } catch (e) {
      parsedTags = typeof tags === 'string' ?
        tags.split(',').map(tag => tag.trim()).filter(tag => tag) : [];
    }
  }

  // Parse isFeatured
  const parsedIsFeatured = isFeatured === 'true' || isFeatured === true;

  // Parse grind options
  let parsedGrindOptions = ['Whole Beans', 'French Press', 'Pour-Over', 'AeroPress', 'Espresso'];
  if (requestBody.grindOptions) {
    try {
      if (typeof requestBody.grindOptions === 'string') {
        if (requestBody.grindOptions.startsWith('[') || requestBody.grindOptions.startsWith('{')) {
          parsedGrindOptions = JSON.parse(requestBody.grindOptions);
        } else {
          parsedGrindOptions = requestBody.grindOptions.split(',').map(g => g.trim()).filter(Boolean);
        }
      } else if (Array.isArray(requestBody.grindOptions)) {
        parsedGrindOptions = requestBody.grindOptions;
      }
    } catch (_) {}
  }
  const defaultGrind = requestBody.defaultGrind?.toString().trim() || (parsedGrindOptions[0] || 'Whole Beans');

  // Create product data
  const productData = {
    name: name.toString().trim(),
    description: description.toString().trim(),
    sizes: validatedSizes,
    images: images.filter(img => img.url),
    categoryId: dbCategory._id,
    categoryAttributes: parsedCategoryAttributes,
    roastLevel: roastLevel?.toString() || parsedCategoryAttributes['roastLevel']?.toString() || undefined,
    origin: origin?.toString().trim() || parsedCategoryAttributes['origin']?.toString().trim() || '',
    flavorNotes: parsedFlavorNotes,
    badge: badge?.toString().trim() || '',
    grindOptions: parsedGrindOptions,
    defaultGrind: defaultGrind,
    compareAtPrice: (compareAtPrice && !isNaN(parseFloat(compareAtPrice))) ? parseFloat(compareAtPrice) : undefined,
    discountBadge: discountBadge?.toString().trim() || undefined,
    material: material?.toString().trim() || undefined,
    brand: brand?.toString().trim() || undefined,
    capacity: capacity?.toString().trim() || undefined,
    inventory: {
      physicalStock: stock,
      lowStockThreshold: lowStockAlert
    },
    tags: parsedTags,
    isFeatured: parsedIsFeatured,
    isActive: true
  };

  try {
    const product = new Product(productData);
    const createdProduct = await product.save();
    
    // Invalidate product catalog cache
    await invalidateCatalog();

    res.status(201).json({
      success: true,
      message: 'Product created successfully',
      data: createdProduct
    });

  } catch (error) {
    // Log detailed error for debugging
    console.error('❌ Product creation error:', error);

    // Check for Duplicate Key Error (E11000)
    if (error.code === 11000) {
      res.status(400);
      const field = Object.keys(error.keyPattern)[0];
      const value = error.keyValue[field];
      throw new Error(`A product with this ${field.split('.').pop()} ("${value}") already exists. Please use a unique name.`);
    }

    // Check if it's a validation error
    if (error.name === 'ValidationError') {
      res.status(400);
      const messages = Object.values(error.errors).map(val => val.message);
      throw new Error(messages.join(', '));
    }

    res.status(500);
    throw new Error('Failed to create product: ' + error.message);
  }
});

// @desc    Update product - UPDATED WITH FORM DATA SUPPORT
// @route   PUT /api/admin/products/:id
// @access  Private/Admin
const updateProduct = asyncHandler(async (req, res) => {
  const product = await Product.findById(req.params.id);

  if (!product) {
    res.status(404);
    throw new Error('Product not found');
  }

  // Check if data is coming as FormData with JSON
  let requestBody = { ...req.body };

  if (req.body.data) {
    try {
      const jsonData = JSON.parse(req.body.data);
      requestBody = { ...requestBody, ...jsonData };
    } catch (error) {
      res.status(400);
      throw new Error('Invalid data format');
    }
  }

  const {
    name,
    description,
    sizes,
    category,
    categoryId,
    categoryAttributes,
    roastLevel,
    origin,
    flavorNotes,
    badge,
    compareAtPrice,
    discountBadge,
    material,
    brand,
    capacity,
    inventory,
    tags,
    isFeatured,
    isActive
  } = requestBody;

  if (name !== undefined) product.name = name.toString().trim();
  if (description !== undefined) product.description = description.toString().trim();

  let rawCat = categoryId || category || product.categoryId;
  let dbCategory = null;
  if (rawCat) {
    if (mongoose.Types.ObjectId.isValid(rawCat)) {
      dbCategory = await Category.findById(rawCat);
    }
    if (!dbCategory) {
      dbCategory = await Category.findOne({
        $or: [
          { slug: String(rawCat).toLowerCase().trim() },
          { name: new RegExp('^' + String(rawCat).trim() + '$', 'i') }
        ]
      });
    }
    if (dbCategory) {
      product.categoryId = dbCategory._id;
    }
  }

  if (categoryAttributes !== undefined || dbCategory) {
    let parsedCategoryAttributes = product.categoryAttributes ? Object.fromEntries(product.categoryAttributes) : {};
    if (categoryAttributes !== undefined) {
      try {
        if (typeof categoryAttributes === 'string') {
          parsedCategoryAttributes = JSON.parse(categoryAttributes);
        } else if (typeof categoryAttributes === 'object') {
          parsedCategoryAttributes = categoryAttributes;
        }
      } catch (e) {
        res.status(400);
        throw new Error('Invalid categoryAttributes format');
      }
    }

    // Auto-sync dedicated fields into categoryAttributes if needed
    const effectiveRoast = roastLevel !== undefined ? roastLevel : product.roastLevel;
    if (effectiveRoast && !parsedCategoryAttributes.roastLevel) {
      parsedCategoryAttributes.roastLevel = effectiveRoast.toString().toLowerCase();
    }
    const effectiveOrigin = origin !== undefined ? origin : product.origin;
    if (effectiveOrigin && !parsedCategoryAttributes.origin) {
      parsedCategoryAttributes.origin = effectiveOrigin.toString().trim();
    }
    if (!parsedCategoryAttributes.packageWeight && Array.isArray(sizes) && sizes[0]?.size) {
      parsedCategoryAttributes.packageWeight = sizes[0].size;
    }

    // Validate attributes if schema exists
    if (dbCategory?.attributeSchema) {
      const missingAttributes = [];
      for (const attr of dbCategory.attributeSchema) {
        const val = parsedCategoryAttributes[attr.key];
        if (attr.required && (val === undefined || val === null || val === '')) {
          missingAttributes.push(attr.label || attr.key);
        }
      }

      if (missingAttributes.length > 0) {
        return res.status(400).json({
          success: false,
          message: `Validation failed: Missing required category attributes: ${missingAttributes.join(', ')}`,
          missingAttributes
        });
      }
    }

    product.categoryAttributes = parsedCategoryAttributes;
  }

  if (material !== undefined) product.material = material?.toString().trim() || undefined;
  if (brand !== undefined) product.brand = brand?.toString().trim() || undefined;
  if (capacity !== undefined) product.capacity = capacity?.toString().trim() || undefined;

  if (roastLevel !== undefined) {
    product.roastLevel = roastLevel.toString();
  } else if (product.categoryAttributes && product.categoryAttributes.get('roastLevel')) {
    product.roastLevel = product.categoryAttributes.get('roastLevel').toString();
  }

  if (origin !== undefined) {
    product.origin = origin.toString().trim();
  } else if (product.categoryAttributes && product.categoryAttributes.get('origin')) {
    product.origin = product.categoryAttributes.get('origin').toString().trim();
  }
  if (badge !== undefined) product.badge = badge.toString().trim();
  if (compareAtPrice !== undefined) {
    product.compareAtPrice = (compareAtPrice && !isNaN(parseFloat(compareAtPrice))) ? parseFloat(compareAtPrice) : null;
  }
  if (discountBadge !== undefined) {
    product.discountBadge = discountBadge ? discountBadge.toString().trim() : null;
  }

  if (isFeatured !== undefined) {
    product.isFeatured = isFeatured === 'true' || isFeatured === true;
  }

  if (requestBody.grindOptions !== undefined) {
    try {
      if (typeof requestBody.grindOptions === 'string') {
        if (requestBody.grindOptions.startsWith('[') || requestBody.grindOptions.startsWith('{')) {
          product.grindOptions = JSON.parse(requestBody.grindOptions);
        } else {
          product.grindOptions = requestBody.grindOptions.split(',').map(g => g.trim()).filter(Boolean);
        }
      } else if (Array.isArray(requestBody.grindOptions)) {
        product.grindOptions = requestBody.grindOptions;
      }
    } catch (_) {}
  }
  if (requestBody.defaultGrind !== undefined) {
    product.defaultGrind = requestBody.defaultGrind.toString().trim();
  }

  if (isActive !== undefined) {
    product.isActive = isActive === 'true' || isActive === true;
  }

  // Update sizes with validation
  if (sizes) {
    let parsedSizes;
    try {
      if (typeof sizes === 'string') {
        parsedSizes = JSON.parse(sizes);
      } else if (Array.isArray(sizes)) {
        parsedSizes = sizes;
      } else {
        throw new Error('Invalid sizes format');
      }

      // Validate sizes
      const validatedSizes = parsedSizes.map(size => {
        const price = parseFloat(size.price);
        if (isNaN(price) || price <= 0) {
          throw new Error(`Invalid price for size ${size.size}`);
        }
        const origPrice = size.originalPrice !== undefined && size.originalPrice !== null && size.originalPrice !== ''
          ? parseFloat(size.originalPrice)
          : null;
        return {
          size: size.size,
          price: price,
          originalPrice: (origPrice && !isNaN(origPrice) && origPrice > 0) ? origPrice : null
        };
      });

      if (validatedSizes.length > 0) {
        product.sizes = validatedSizes;
      }
    } catch (error) {
      res.status(400);
      throw new Error('Invalid sizes format: ' + error.message);
    }
  }

  // Update inventory with validation
  if (inventory) {
    let stock = product.inventory.physicalStock;
    let lowStockAlert = product.inventory.lowStockThreshold;

    try {
       let invObj = inventory;
       if (typeof inventory === 'string') {
         invObj = JSON.parse(inventory);
       }

       if (typeof invObj === 'object') {
         if (invObj.physicalStock !== undefined) {
           stock = parseInt(invObj.physicalStock);
           if (isNaN(stock) || stock < 0) {
             res.status(400);
             throw new Error('Invalid physical stock quantity');
           }
         }
         if (invObj.lowStockThreshold !== undefined) {
           lowStockAlert = parseInt(invObj.lowStockThreshold);
           if (isNaN(lowStockAlert) || lowStockAlert < 0) {
             res.status(400);
             throw new Error('Invalid low stock threshold value');
           }
         }
       }
    } catch (e) {
       if (res.statusCode !== 400) {
         res.status(400);
         throw new Error('Invalid inventory format');
       }
       throw e;
    }

    product.inventory = {
      physicalStock: stock,
      lowStockThreshold: lowStockAlert,
      reservedStock: product.inventory.reservedStock || 0
    };
  }

  // Update arrays
  if (flavorNotes !== undefined) {
    if (typeof flavorNotes === 'string') {
      product.flavorNotes = flavorNotes.split(',').map(note => note.trim()).filter(note => note);
    } else if (Array.isArray(flavorNotes)) {
      product.flavorNotes = flavorNotes;
    }
  }

  if (tags !== undefined) {
    if (typeof tags === 'string') {
      product.tags = tags.split(',').map(tag => tag.trim()).filter(tag => tag);
    } else if (Array.isArray(tags)) {
      product.tags = tags;
    }
  }

  // Add new images
  if (req.files && req.files.length > 0) {
    const newImages = req.files.map(file => ({
      public_id: file.filename,
      url: file.path
    }));
    product.images = [...product.images, ...newImages];
  }

  const updatedProduct = await product.save();

  // Invalidate product catalog cache
  await invalidateCatalog();

  res.json({
    success: true,
    message: 'Product updated successfully',
    data: updatedProduct
  });
});

const updateProductStock = asyncHandler(async (req, res) => {
  console.log('📦 [STOCK_UPDATE_HIT]', { id: req.params.id, body: req.body });
  const product = await Product.findById(req.params.id);
  if (!product) {
    console.error('❌ [STOCK_UPDATE_ERROR] Product not found:', req.params.id);
    res.status(404);
    throw new Error('Product not found');
  }

  const { physicalStock, lowStockThreshold, adjustment, mode } = req.body;

  if (mode === 'adjust' && adjustment !== undefined) {
    const delta = parseInt(adjustment);
    if (isNaN(delta)) { res.status(400); throw new Error('Invalid adjustment value'); }
    product.inventory.physicalStock = Math.max(0, (product.inventory.physicalStock || 0) + delta);
  } else if (physicalStock !== undefined) {
    const newStock = parseInt(physicalStock);
    if (isNaN(newStock) || newStock < 0) { res.status(400); throw new Error('Invalid physical stock value'); }
    product.inventory.physicalStock = newStock;
  }

  if (lowStockThreshold !== undefined) {
    const alert = parseInt(lowStockThreshold);
    if (!isNaN(alert) && alert >= 0) product.inventory.lowStockThreshold = alert;
  }

  product.inStock = product.availableStock > 0;
  const updated = await product.save();

  // Invalidate product catalog cache
  await invalidateCatalog();

  console.log(`📦 Stock updated: ${product.name} → ${product.inventory.physicalStock} units`);

  res.json({
    success: true,
    message: `Stock updated to ${updated.inventory.physicalStock} units`,
    data: { 
      physicalStock: updated.inventory.physicalStock, 
      reservedStock: updated.inventory.reservedStock, 
      availableStock: updated.availableStock, 
      lowStockThreshold: updated.inventory.lowStockThreshold, 
      inStock: updated.inStock 
    }
  });
});

// @desc    Delete product - ROBUST VERSION (bypasses legacy schema validation blocks)
// @route   DELETE /api/admin/products/:id
// @access  Private/Admin
const deleteProduct = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const product = await Product.findById(id);

  if (!product) {
    res.status(404);
    throw new Error('Product not found');
  }

  // If permanent delete requested, remove document directly;
  // Otherwise soft delete using updateOne without runValidators so legacy/incomplete fields never block deletion
  if (req.query.permanent === 'true') {
    await Product.deleteOne({ _id: id });
  } else {
    await Product.updateOne({ _id: id }, { $set: { isActive: false } }, { runValidators: false });
  }
  
  // Invalidate product catalog cache
  try {
    if (typeof clearProductCache === 'function') clearProductCache();
    await invalidateCatalog();
  } catch (cacheErr) {
    console.warn('Cache invalidation notice on delete:', cacheErr.message);
  }

  res.json({
    success: true,
    message: 'Product deleted successfully'
  });
});

// @desc    Get all users
// @route   GET /api/admin/users
// @access  Private/Admin
const getUsers = asyncHandler(async (req, res) => {
  const { page = 1, limit = 10, search, role } = req.query;
  const skip = (page - 1) * limit;

  let filter = {};

  if (role && role !== 'all') {
    filter.userType = role;
  }

  if (search) {
    filter.$or = [
      { firstName: { $regex: search, $options: 'i' } },
      { lastName: { $regex: search, $options: 'i' } },
      { email: { $regex: search, $options: 'i' } }
    ];
  }

  const users = await User.find(filter)
    .select('-password -verificationCode -verificationCodeExpires -resetPasswordToken -resetPasswordExpires -twoFactorCode +lockUntil +loginAttempts')
    .sort({ createdAt: -1 })
    .skip(skip)
    .limit(parseInt(limit));

  const total = await User.countDocuments(filter);

  res.json({
    success: true,
    data: {
      users,
      pagination: {
        current: parseInt(page),
        pages: Math.ceil(total / limit),
        total
      }
    }
  });
});

// Helper: Account protection rule — cannot remove, demote, or lock the last admin or last super_admin
const ensureNotLastAdminOrSuperAdmin = async (targetUser, verb = 'modify') => {
  const targetCanonical = normalizeRole(targetUser);
  if (targetCanonical === ROLES.SUPER_ADMIN) {
    const activeSuperAdmins = await User.countDocuments({
      role: { $in: ['super-admin', 'super_admin'] },
      isActive: { $ne: false }
    });
    if (activeSuperAdmins <= 1) {
      const err = new Error(`Protection rule: cannot ${verb} the last remaining Super Admin account.`);
      err.statusCode = 400;
      throw err;
    }
  } else if (targetCanonical === ROLES.ADMIN) {
    const activeAdmins = await User.countDocuments({
      role: { $in: ['admin', 'owner'] },
      isActive: { $ne: false }
    });
    if (activeAdmins <= 1) {
      const err = new Error(`Protection rule: cannot ${verb} the last remaining Admin account.`);
      err.statusCode = 400;
      throw err;
    }
  }
};

// @desc    Update user role
// @route   PUT /api/admin/users/:id/role
// @access  Private/Super Admin
const updateUserRole = asyncHandler(async (req, res) => {
  const { role } = req.body;

  // Permission check via single config (admins.manage)
  if (!can(req.user, 'admins.manage')) {
    await logActivity(req, 'UPDATE_ROLE', `UNAUTHORIZED ATTEMPT to promote ${req.params.id} to ${role}`, req.user._id, {
      attemptedRole: role,
      targetUserId: req.params.id,
      ip: req.ip,
      email: req.user.email,
      severity: 'HIGH_RISK_ACTION'
    });

    res.status(403);
    throw new Error('Access Denied: Insufficient permissions to change user roles.');
  }

  const user = await User.findById(req.params.id);

  if (!user) {
    res.status(404);
    throw new Error('User not found');
  }

  // Protection rule: an admin cannot change their own role
  if (user._id.toString() === req.user._id.toString()) {
    res.status(400);
    throw new Error('Protection rule: you cannot change your own role.');
  }

  const oldRole = user.role;
  const oldCanonical = normalizeRole(oldRole);
  const newCanonical = normalizeRole(role);

  // Protection rule: cannot demote the last remaining admin or super_admin
  if (oldCanonical !== newCanonical) {
    try {
      await ensureNotLastAdminOrSuperAdmin(user, 'demote');
    } catch (e) {
      res.status(e.statusCode || 400);
      throw e;
    }
  }

  user.role = role;

  // Keep userType aligned with role
  if (newCanonical === ROLES.ADMIN || newCanonical === ROLES.SUPER_ADMIN) {
    user.userType = 'admin';
  } else if (newCanonical === ROLES.CUSTOMER) {
    user.userType = 'customer';
  }

  await user.save();

  // Dispatch Security Alert on Role Change
  if (oldRole !== role) {
    import('../utils/securityAlerts.js').then(({ dispatchSecurityAlert }) => {
      dispatchSecurityAlert({
        eventTitle: 'User Role Changed',
        eventDescription: `User **${user.email}** had their role updated from **${oldRole}** to **${role}** by admin **${req.user.email}**.`,
        ipAddress: req.ip || req.headers['x-forwarded-for'] || req.socket.remoteAddress,
        userAccount: user.email,
        severity: 'WARNING',
        metadata: {
          'Old Role': oldRole,
          'New Role': role,
          'Admin Actor': req.user.email
        }
      });
    }).catch(e => console.error('Alert error:', e));
  }

  await logActivity(req, 'UPDATE_ROLE', `Role updated for ${user.email} from ${oldRole} to ${role}`, user._id, {
    oldRole,
    newRole: role,
    actor: req.user.email,
    targetType: 'user'
  });

  res.json({
    success: true,
    message: `User role updated to ${role} successfully`,
    data: user
  });
});

// @desc    Delete user
// @route   DELETE /api/admin/users/:id
// @access  Private/Admin
const deleteUser = asyncHandler(async (req, res) => {
  const user = await User.findById(req.params.id);

  if (!user) {
    res.status(404);
    throw new Error('User not found');
  }

  // Prevent deleting self
  if (user._id.toString() === req.user._id.toString()) {
    res.status(400);
    throw new Error('You cannot delete your own admin account');
  }

  // Only super_admin (admins.remove) can remove admin or super_admin accounts
  const targetCanonical = normalizeRole(user);
  if ((targetCanonical === ROLES.ADMIN || targetCanonical === ROLES.SUPER_ADMIN) && !can(req.user, 'admins.remove')) {
    res.status(403);
    throw new Error('Access Denied: Only Super Admin can remove admin accounts.');
  }

  // Protection rule: cannot remove the last remaining admin or super_admin
  try {
    await ensureNotLastAdminOrSuperAdmin(user, 'remove');
  } catch (e) {
    res.status(e.statusCode || 400);
    throw e;
  }

  await user.deleteOne();

  await logActivity(req, 'DELETE_USER', user.email, user._id, {
    targetRole: user.role,
    targetType: 'user',
    actor: req.user.email
  });

  res.json({
    success: true,
    message: 'User deleted successfully'
  });
});

// @desc    Get all contacts
// @route   GET /api/admin/contacts
// @access  Private/Admin
const getContacts = asyncHandler(async (req, res) => {
  const { page = 1, limit = 10, status, search } = req.query;
  const skip = (page - 1) * limit;

  let filter = {};
  if (status && status !== 'all') {
    filter.status = status;
  }

  if (search && search.trim()) {
    const s = search.trim();
    const searchRegex = new RegExp(s.replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&'), 'i');
    const orConditions = [
      { ticketNumber: searchRegex },
      { name: searchRegex },
      { email: searchRegex },
      { subject: searchRegex },
      { orderNumber: searchRegex }
    ];

    if (mongoose.Types.ObjectId.isValid(s)) {
      orConditions.push({ _id: s });
    }

    if (filter.$or) {
      filter = { $and: [filter, { $or: orConditions }] };
    } else {
      filter.$or = orConditions;
    }
  }

  const contacts = await Contact.find(filter)
    .populate('user', 'firstName lastName email phone passwordChangedAt allowPasswordChangeOverride')
    .sort({ createdAt: -1 })
    .skip(skip)
    .limit(parseInt(limit));

  const total = await Contact.countDocuments(filter);

  res.json({
    success: true,
    data: {
      contacts,
      pagination: {
        current: parseInt(page),
        pages: Math.ceil(total / limit),
        total
      }
    }
  });
});

// @desc    Update contact status
// @route   PUT /api/admin/contacts/:id/status
// @access  Private/Admin
const updateContactStatus = asyncHandler(async (req, res) => {
  const { status, adminResponse } = req.body;

  const contact = await Contact.findByIdAndUpdate(
    req.params.id,
    {
      status,
      ...(adminResponse && { adminResponse }),
      respondedAt: new Date()
    },
    { new: true }
  );

  if (!contact) {
    res.status(404);
    throw new Error('Contact submission not found');
  }

  const ticketRef = contact.ticketNumber || `TKT-${contact._id.toString().slice(-6).toUpperCase()}`;

  // Send email response if status is 'replied' and we have a response body
  if (status === 'replied' && adminResponse) {
    try {
      await sendEmail({
        to: contact.email,
        subject: `Re: [${ticketRef}] ${contact.subject} - Rerendet Coffee Support`,
        html: `
          <div style="font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; color: #333;">
            <div style="text-align: center; margin-bottom: 20px;">
              <h2 style="color: #6F4E37;">Rerendet Coffee</h2>
              <span style="font-size: 12px; color: #8b7566; text-transform: uppercase; letter-spacing: 1.5px; font-weight: bold;">
                Ticket Reference: #${ticketRef}
              </span>
            </div>
            
            <div style="background: #ffffff; padding: 25px; border-radius: 8px; border: 1px solid #e0e0e0;">
              <p>Dear ${contact.name},</p>
              
              <p>Thank you for contacting us. We have received your message regarding "<strong>${contact.subject}</strong>" (Ref: <strong>#${ticketRef}</strong>).</p>
              
              <div style="margin: 20px 0; padding: 15px; background: #f9f9f9; border-left: 4px solid #6F4E37; border-radius: 4px;">
                <p style="margin: 0; font-weight: bold; color: #555;">Our Response:</p>
                <p style="margin-top: 8px; white-space: pre-wrap;">${adminResponse}</p>
              </div>

              <p>If you have any further questions regarding this matter, simply reply to this email quoting reference <strong>#${ticketRef}</strong>.</p>
              
              <p style="margin-top: 30px; font-size: 14px; color: #777;">
                Warm regards,<br>
                The Rerendet Coffee Team
              </p>
            </div>
            
            <div style="margin-top: 20px; font-size: 12px; color: #999; text-align: center; border-top: 1px solid #eee; padding-top: 10px;">
              <p>Original inquiry submitted on ${new Date(contact.createdAt).toLocaleDateString()}:</p>
              <p><em>"${contact.message}"</em></p>
            </div>
          </div>
        `
      });

    } catch (emailError) {
      console.error('❌ Failed to send admin response email:', emailError);
      // We don't fail the request, but we log the error
    }
  }

  // Log the activity
  logActivity(req, 'UPDATE_CONTACT_STATUS', contact.subject, contact._id, { status: contact.status });

  res.json({
    success: true,
    message: 'Contact status updated successfully',
    data: contact
  });
});

// @desc    Delete contact
// @route   DELETE /api/admin/contacts/:id
// @access  Private/Admin
const deleteContact = asyncHandler(async (req, res) => {
  const contact = await Contact.findById(req.params.id);

  if (!contact) {
    res.status(404);
    throw new Error('Contact not found');
  }

  await contact.deleteOne();

  // Log the activity
  logActivity(req, 'DELETE_CONTACT', contact.subject, contact._id, { email: contact.email });

  res.json({
    success: true,
    message: 'Contact deleted successfully'
  });
});

// @desc    Toggle password change unlock/override for a customer
// @route   PUT /api/admin/contacts/:id/unlock-password
// @access  Private/Admin
const toggleCustomerPasswordUnlock = asyncHandler(async (req, res) => {
  const { reason, unlock } = req.body;

  let contact = await Contact.findById(req.params.id);
  let user = null;

  if (contact) {
    if (contact.user) {
      user = await User.findById(contact.user);
    }
    if (!user && contact.email) {
      user = await User.findOne({ email: contact.email.toLowerCase() });
    }
  } else {
    user = await User.findById(req.params.id);
  }

  if (!user) {
    res.status(404);
    throw new Error('Registered customer account not found for this inquiry.');
  }

  const shouldUnlock = typeof unlock === 'boolean' ? unlock : !user.allowPasswordChangeOverride;

  user.allowPasswordChangeOverride = shouldUnlock;
  user.passwordOverrideGrantedAt = shouldUnlock ? new Date() : null;
  user.passwordOverrideGrantedBy = shouldUnlock ? req.user._id : null;
  user.passwordOverrideExpiresAt = shouldUnlock ? new Date(Date.now() + 24 * 60 * 60 * 1000) : null; // 24-hour expiration
  user.passwordOverrideReason = shouldUnlock ? (reason?.trim() || 'Customer requested early password change') : null;

  await user.save({ validateBeforeSave: false });

  // Log activity
  logActivity(
    req,
    shouldUnlock ? 'UNLOCK_PASSWORD_COOLDOWN' : 'REVOKE_PASSWORD_COOLDOWN',
    `Password change cooldown ${shouldUnlock ? 'unlocked (24h override)' : 'revoked'} for ${user.email}`,
    user._id,
    { 
      reason: user.passwordOverrideReason, 
      contactId: contact?._id,
      expiresAt: user.passwordOverrideExpiresAt 
    }
  );

  res.json({
    success: true,
    message: shouldUnlock
      ? `Password policy override granted for ${user.firstName || user.email} (valid for 24 hours). They can now change their password immediately in their dashboard.`
      : `Password policy override revoked for ${user.firstName || user.email}. 30-day policy restored.`,
    data: {
      userId: user._id,
      email: user.email,
      allowPasswordChangeOverride: user.allowPasswordChangeOverride,
      passwordOverrideReason: user.passwordOverrideReason,
      passwordOverrideExpiresAt: user.passwordOverrideExpiresAt,
      passwordChangedAt: user.passwordChangedAt
    }
  });
});

// @desc    Get settings
// @route   GET /api/admin/settings
// @access  Private/Admin
const getSettings = asyncHandler(async (req, res) => {
  let settings = await Settings.findOne();

  if (!settings) {
    settings = new Settings();
    await settings.save();
  }

  res.json({
    success: true,
    data: settings
  });
});

// @desc    Update settings
// @route   PUT /api/admin/settings
// @access  Private/Admin
const updateSettings = asyncHandler(async (req, res) => {
  // Fetch current settings BEFORE update to compare maintenance state
  const currentSettings = await Settings.findOne();
  const wasMaintenance = currentSettings?.maintenance?.enabled || false;
  const isMaintenanceNow = req.body.maintenance?.enabled === true || req.body.maintenance?.enabled === 'true';

  const updatedSettings = await Settings.findOneAndUpdate(
    {},
    { $set: req.body },
    {
      new: true,
      upsert: true,
      runValidators: true
    }
  );

    // Dynamic dynamic administrator downtime email alert
    const notifyAdminsDowntime = async () => {
      try {
        if (isMaintenanceNow) {
          const admins = await User.find({ role: { $in: ['admin', 'super-admin'] } }).select('email firstName');
          console.log(`🛡️ [Cybersecurity Security Alert] Dispatching automatic downtime notifications to ${admins.length} administrators...`);
          await Promise.allSettled(admins.map(admin =>
            sendEmail({
              to: admin.email,
              subject: '⚠️ Alert: Rerendet Coffee Downtime Activated',
              html: `
                <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 25px; border: 1px solid #ef4444; border-radius: 12px; background-color: #ffffff;">
                  <h2 style="color: #ef4444; margin: 0 0 10px;">⚠️ Authoritative Downtime Event Alert</h2>
                  <p style="font-size: 15px; color: #333;">Hello ${admin.firstName},</p>
                  <p style="font-size: 14px; color: #555;">This is an automated security broadcast. Rerendet Coffee has been put into <strong>Maintenance Mode / Downtime</strong> successfully.</p>
                  <p style="font-size: 14px; color: #555; padding: 10px; background-color: #fef2f2; border-left: 4px solid #ef4444;">
                    <strong>Status:</strong> Active Downtime Blocked
                  </p>
                  <p style="font-size: 13px; color: #888; margin-top: 25px;">Logged under security compliance audit trails.</p>
                </div>
              `
            })
          ));
        }
      } catch (err) {
        console.error('❌ Failed to email admins downtime notification:', err.message);
      }
    };

    // Asynchronous email notification logic (Fire and Forget)
    const notifyCustomers = async () => {
      try {
        if (isMaintenanceNow && !wasMaintenance) {
          // Maintenance STARTED

          const customers = await User.find({ userType: 'customer' }).select('email firstName');



          // Send in parallel batches of 10 to avoid overwhelming SMTP
          const batchSize = 10;
          for (let i = 0; i < customers.length; i += batchSize) {
            const batch = customers.slice(i, i + batchSize);
            await Promise.all(batch.map(customer =>
              sendEmail({
                to: customer.email,
                subject: 'Scheduled Maintenance - Rerendet Coffee',
                html: getMaintenanceEmail(req.body.maintenance.message || currentSettings.maintenance.message, currentSettings.store?.logo)
              }).catch(err => console.error(`Failed to send to ${customer.email}`, err.message))
            ));
          }

        } else if (!isMaintenanceNow && wasMaintenance) {
          // Maintenance ENDED

          const customers = await User.find({ userType: 'customer' }).select('email firstName');



          // Send in parallel batches of 10
          const batchSize = 10;
          for (let i = 0; i < customers.length; i += batchSize) {
            const batch = customers.slice(i, i + batchSize);
            await Promise.all(batch.map(customer =>
              sendEmail({
                to: customer.email,
                subject: 'We are Back Online! - Rerendet Coffee',
                html: getMaintenanceResolvedEmail(currentSettings.store?.logo)
              }).catch(err => console.error(`Failed to send to ${customer.email}`, err.message))
            ));
          }
        }
      } catch (error) {
        console.error('❌ Error in maintenance notification job:', error);
      }
    };

    // Execute functionality strictly after response or async
    notifyCustomers();
    notifyAdminsDowntime();

  res.json({
    success: true,
    message: 'Settings updated successfully',
    data: updatedSettings
  });
});

// @desc    Get sales analytics
// @route   GET /api/admin/analytics/sales
// @access  Private/Admin
// Shared helper to resolve timeframe + custom from/to into { startDate, endDate, prevStart, prevEnd, dateFilter, prevDateFilter }
const resolveReportDateRange = (query = {}, defaultPeriod = 'all') => {
  const period = query.period || query.timeframe || defaultPeriod;
  const now = new Date();
  let startDate = null;
  let endDate = now;

  if (query.from || query.to) {
    if (query.from) {
      const parsedFrom = new Date(String(query.from));
      if (!Number.isNaN(parsedFrom.getTime())) {
        parsedFrom.setHours(0, 0, 0, 0);
        startDate = parsedFrom;
      }
    }
    if (query.to) {
      const parsedTo = new Date(String(query.to));
      if (!Number.isNaN(parsedTo.getTime())) {
        parsedTo.setHours(23, 59, 59, 999);
        endDate = parsedTo;
      }
    }
  } else if (period && period !== 'all') {
    switch (period) {
      case '7d': startDate = moment().subtract(7, 'days').startOf('day').toDate(); break;
      case '30d': startDate = moment().subtract(30, 'days').startOf('day').toDate(); break;
      case '90d': startDate = moment().subtract(90, 'days').startOf('day').toDate(); break;
      case '1y': startDate = moment().subtract(1, 'year').startOf('day').toDate(); break;
      default: startDate = null;
    }
  }

  let prevStart = null;
  let prevEnd = null;
  if (startDate) {
    const spanMs = Math.max(24 * 60 * 60 * 1000, endDate.getTime() - startDate.getTime());
    prevEnd = new Date(startDate.getTime());
    prevStart = new Date(startDate.getTime() - spanMs);
  }

  const dateFilter = startDate
    ? { createdAt: { $gte: startDate, $lte: endDate } }
    : (query.to ? { createdAt: { $lte: endDate } } : {});

  const prevDateFilter = prevStart && prevEnd
    ? { createdAt: { $gte: prevStart, $lt: prevEnd } }
    : null;

  return { startDate, endDate, prevStart, prevEnd, dateFilter, prevDateFilter };
};

const calcPctTrend = (cur, prev) => {
  const c = Number(cur || 0);
  const p = Number(prev || 0);
  if (p <= 0) return c > 0 ? 100 : 0;
  return Number((((c - p) / p) * 100).toFixed(1));
};

const resolveOrderCustomerName = (o) => {
  if (o.contact?.name) return o.contact.name;
  const shipFull = `${o.shippingAddress?.firstName || ''} ${o.shippingAddress?.lastName || ''}`.trim();
  if (shipFull) return shipFull;
  if (o.shippingAddress?.name) return o.shippingAddress.name;
  const userFull = `${o.user?.firstName || ''} ${o.user?.lastName || ''}`.trim();
  if (userFull) return userFull;
  return 'Guest Customer';
};

const getSalesAnalytics = asyncHandler(async (req, res) => {
  const { startDate, endDate, prevStart, prevEnd, dateFilter, prevDateFilter } =
    resolveReportDateRange(req.query, '30d');

  const todayStart = moment().startOf('day').toDate();
  const yesterdayStart = moment().subtract(1, 'day').startOf('day').toDate();
  const CheckoutDraft = (await import('../models/CheckoutDraft.js').catch(() => null))?.default;

  const customerKeyExpr = {
    $ifNull: [
      '$user',
      { $ifNull: ['$contact.phone', { $ifNull: ['$shippingAddress.phone', '$_id'] }] }
    ]
  };

  const paidMatch = { ...dateFilter, paymentStatus: 'paid' };
  const prevPaidMatch = prevDateFilter ? { ...prevDateFilter, paymentStatus: 'paid' } : null;

  // 1. Parallel Aggregations (single request powers Dashboard + Sales)
  const [
    mainStats,
    unitsSoldStats,
    dailySales,
    categoryData,
    topProductsRaw,
    allBuyerStats,
    fulfillmentData,
    prevStats,
    prevUnitsSoldStats,
    prevBuyerCount,
    totalOrdersInPeriod,
    newCustCount,
    prevNewCustCount,
    latestPaidOrder,
    // Today vs Yesterday strip
    todayPaidStats,
    yesterdayPaidStats,
    todayPendingCount,
    yesterdayPendingCount,
    // Needs Attention counts
    awaitingShipmentCount,
    failedPaymentsCount,
    allProductsStock,
    openPendingOrders,
    checkoutDraftsCount
  ] = await Promise.all([
    // Core Paid Stats
    Order.aggregate([
      { $match: paidMatch },
      { $group: { _id: null, totalRevenue: { $sum: '$total' }, totalOrders: { $sum: 1 } } }
    ]),
    // True Total Units Sold
    Order.aggregate([
      { $match: paidMatch },
      { $unwind: '$items' },
      { $group: { _id: null, unitsSold: { $sum: { $ifNull: ['$items.quantity', 1] } } } }
    ]),
    // Daily Timeline (paid revenue + paid orders)
    Order.aggregate([
      { $match: paidMatch },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
          total: { $sum: '$total' },
          orders: { $sum: 1 }
        }
      },
      { $sort: { _id: 1 } }
    ]),
    // Category Distribution (resolves Product.categoryId -> Category.name)
    Order.aggregate([
      { $match: paidMatch },
      { $unwind: '$items' },
      { $lookup: { from: 'products', localField: 'items.product', foreignField: '_id', as: 'prod' } },
      { $unwind: { path: '$prod', preserveNullAndEmptyArrays: true } },
      { $lookup: { from: 'categories', localField: 'prod.categoryId', foreignField: '_id', as: 'cat' } },
      { $unwind: { path: '$cat', preserveNullAndEmptyArrays: true } },
      {
        $group: {
          _id: {
            $ifNull: [
              '$cat.name',
              { $ifNull: ['$prod.category', 'Uncategorized'] }
            ]
          },
          count: { $sum: { $ifNull: ['$items.quantity', 1] } },
          revenue: {
            $sum: {
              $ifNull: [
                '$items.itemTotal',
                { $multiply: [{ $ifNull: ['$items.price', 0] }, { $ifNull: ['$items.quantity', 1] }] }
              ]
            }
          }
        }
      },
      { $sort: { revenue: -1, count: -1 } }
    ]),
    // Top Products (up to 50 for "top 8 + view all" and "top 5 by revenue")
    Order.aggregate([
      { $match: paidMatch },
      { $unwind: '$items' },
      {
        $group: {
          _id: '$items.name',
          productId: { $first: '$items.product' },
          sales: { $sum: { $ifNull: ['$items.quantity', 1] } },
          revenue: {
            $sum: {
              $ifNull: [
                '$items.itemTotal',
                { $multiply: [{ $ifNull: ['$items.price', 0] }, { $ifNull: ['$items.quantity', 1] }] }
              ]
            }
          }
        }
      },
      { $sort: { revenue: -1, sales: -1 } },
      { $limit: 50 },
      { $project: { name: '$_id', productId: 1, sales: 1, revenue: 1, _id: 0 } }
    ]),
    // All Unique Paying Customers in Period
    Order.aggregate([
      { $match: paidMatch },
      { $lookup: { from: 'users', localField: 'user', foreignField: '_id', as: 'u' } },
      { $unwind: { path: '$u', preserveNullAndEmptyArrays: true } },
      {
        $group: {
          _id: customerKeyExpr,
          name: {
            $first: {
              $ifNull: [
                '$contact.name',
                {
                  $cond: [
                    { $ifNull: ['$u._id', false] },
                    { $trim: { input: { $concat: [{ $ifNull: ['$u.firstName', ''] }, ' ', { $ifNull: ['$u.lastName', ''] }] } } },
                    { $ifNull: ['$shippingAddress.name', 'Guest Customer'] }
                  ]
                }
              ]
            }
          },
          orders: { $sum: 1 },
          spent: { $sum: '$total' }
        }
      },
      { $sort: { spent: -1 } }
    ]),
    // Fulfillment Breakdown
    Order.aggregate([
      { $match: dateFilter },
      { $group: { _id: '$fulfillmentStatus', count: { $sum: 1 } } }
    ]),
    // Previous Period Stats
    prevPaidMatch
      ? Order.aggregate([
          { $match: prevPaidMatch },
          { $group: { _id: null, totalRevenue: { $sum: '$total' }, totalOrders: { $sum: 1 } } }
        ])
      : Promise.resolve([]),
    prevPaidMatch
      ? Order.aggregate([
          { $match: prevPaidMatch },
          { $unwind: '$items' },
          { $group: { _id: null, unitsSold: { $sum: { $ifNull: ['$items.quantity', 1] } } } }
        ])
      : Promise.resolve([]),
    prevPaidMatch
      ? Order.aggregate([
          { $match: prevPaidMatch },
          { $group: { _id: customerKeyExpr } },
          { $count: 'count' }
        ])
      : Promise.resolve([]),
    Order.countDocuments(dateFilter),
    User.countDocuments({ ...dateFilter, userType: 'customer' }),
    prevDateFilter ? User.countDocuments({ ...prevDateFilter, userType: 'customer' }) : Promise.resolve(0),
    Order.findOne({ paymentStatus: 'paid' }).sort({ createdAt: -1 }).select('createdAt').lean(),
    // Today Strip
    Order.aggregate([
      { $match: { createdAt: { $gte: todayStart }, paymentStatus: 'paid' } },
      { $group: { _id: null, revenue: { $sum: '$total' }, orders: { $sum: 1 } } }
    ]),
    Order.aggregate([
      { $match: { createdAt: { $gte: yesterdayStart, $lt: todayStart }, paymentStatus: 'paid' } },
      { $group: { _id: null, revenue: { $sum: '$total' }, orders: { $sum: 1 } } }
    ]),
    Order.countDocuments({ createdAt: { $gte: todayStart }, paymentStatus: 'pending' }),
    Order.countDocuments({ createdAt: { $gte: yesterdayStart, $lt: todayStart }, paymentStatus: 'pending' }),
    // Attention: Orders awaiting shipment (paid & not shipped/delivered/returned)
    Order.countDocuments({
      paymentStatus: 'paid',
      orderStatus: { $ne: 'cancelled' },
      fulfillmentStatus: { $nin: ['shipped', 'delivered', 'returned'] }
    }),
    // Attention: Failed or expired payments in current period
    Order.countDocuments({
      ...dateFilter,
      paymentStatus: { $in: ['failed', 'expired'] }
    }),
    // Attention: Low & Out-of-stock products
    Product.find({ isActive: { $ne: false } }).select('inventory stock').lean(),
    // Attention: Open abandoned orders (pending payment & open)
    Order.aggregate([
      {
        $match: {
          $or: [{ paymentStatus: 'pending' }, { status: 'pending_payment' }],
          orderStatus: 'open'
        }
      },
      { $group: { _id: null, count: { $sum: 1 }, value: { $sum: { $ifNull: ['$total', 0] } } } }
    ]),
    CheckoutDraft ? CheckoutDraft.countDocuments({}) : Promise.resolve(0)
  ]);

  const stats = mainStats[0] || { totalRevenue: 0, totalOrders: 0 };
  const productsSold = unitsSoldStats[0]?.unitsSold || 0;
  const pStats = prevStats[0] || { totalRevenue: 0, totalOrders: 0 };
  const prevProductsSold = prevUnitsSoldStats[0]?.unitsSold || 0;
  const prevActiveCustomers = prevBuyerCount[0]?.count || 0;

  const averageOrderValue = stats.totalOrders > 0 ? stats.totalRevenue / stats.totalOrders : 0;
  const prevAov = pStats.totalOrders > 0 ? pStats.totalRevenue / pStats.totalOrders : 0;

  // Today vs Yesterday
  const tPaid = todayPaidStats[0] || { revenue: 0, orders: 0 };
  const yPaid = yesterdayPaidStats[0] || { revenue: 0, orders: 0 };

  // Low & out of stock count
  const lowAndOutStock = allProductsStock.filter(p => {
    const phys = Number(p.inventory?.physicalStock ?? p.inventory?.stock ?? p.stock ?? 0);
    const resv = Number(p.inventory?.reservedStock ?? 0);
    const avail = Math.max(0, phys - resv);
    const threshold = Number(p.inventory?.lowStockThreshold ?? 10);
    return avail <= threshold;
  }).length;

  const abandonedAgg = openPendingOrders[0] || { count: 0, value: 0 };

  // Fulfillment breakdown
  const labelMap = {
    unfulfilled: 'Confirmed',
    confirmed: 'Confirmed',
    packed: 'Processing',
    processing: 'Processing',
    shipped: 'Shipped',
    delivered: 'Delivered',
    returned: 'Returned'
  };
  const mergedFulfillment = {};
  for (const f of fulfillmentData) {
    const label = labelMap[String(f._id || '').toLowerCase()] || 'Confirmed';
    mergedFulfillment[label] = (mergedFulfillment[label] || 0) + f.count;
  }
  const fTotal = Object.values(mergedFulfillment).reduce((s, c) => s + c, 0) || 1;
  const fulfillmentBreakdown = Object.entries(mergedFulfillment).map(([name, count]) => ({
    name,
    count,
    value: Math.round((count / fTotal) * 100)
  }));

  // Category distribution
  const totalCatUnits = categoryData.reduce((s, c) => s + (c.count || 0), 0) || 1;
  const categoryDistribution = categoryData.map(c => ({
    name: c._id || 'Uncategorized',
    units: c.count,
    revenue: c.revenue || 0,
    value: Math.round((c.count / totalCatUnits) * 100)
  }));

  const activeCustomers = allBuyerStats.length;
  const returningBuyers = allBuyerStats.filter(b => b.orders > 1).length;
  const retentionRate = activeCustomers > 0
    ? Number(((returningBuyers / activeCustomers) * 100).toFixed(1))
    : 0;
  const conversionRate = totalOrdersInPeriod > 0
    ? Number(((stats.totalOrders / totalOrdersInPeriod) * 100).toFixed(1))
    : 0;

  res.json({
    success: true,
    data: {
      salesData: dailySales,
      categoryDistribution,
      fulfillmentBreakdown,
      topProducts: topProductsRaw,
      topProductsByRevenue: topProductsRaw.slice(0, 5),
      topCustomers: allBuyerStats.slice(0, 8).map(c => ({ name: c.name || 'Customer', orders: c.orders, spent: c.spent })),
      totalRevenue: stats.totalRevenue,
      totalOrders: stats.totalOrders,
      productsSold,
      activeCustomers,
      averageOrderValue,
      conversionRate,
      retentionRate,
      lastOrderDate: latestPaidOrder?.createdAt || null,
      revenueTrend: calcPctTrend(stats.totalRevenue, pStats.totalRevenue),
      ordersTrend: calcPctTrend(stats.totalOrders, pStats.totalOrders),
      aovTrend: calcPctTrend(averageOrderValue, prevAov),
      activeCustomersTrend: calcPctTrend(activeCustomers, prevActiveCustomers),
      customersTrend: calcPctTrend(newCustCount, prevNewCustCount),
      productsTrend: calcPctTrend(productsSold, prevProductsSold),
      today: {
        revenue: tPaid.revenue,
        orders: tPaid.orders,
        pendingPayments: todayPendingCount,
        revenueTrend: calcPctTrend(tPaid.revenue, yPaid.revenue),
        ordersTrend: calcPctTrend(tPaid.orders, yPaid.orders),
        pendingTrend: calcPctTrend(todayPendingCount, yesterdayPendingCount)
      },
      attention: {
        awaitingShipment: awaitingShipmentCount,
        failedPayments: failedPaymentsCount,
        lowAndOutStock,
        abandonedCarts: {
          count: (abandonedAgg.count || 0) + (checkoutDraftsCount || 0),
          value: abandonedAgg.value || 0
        }
      },
      periodBounds: {
        from: startDate,
        to: endDate,
        prevFrom: prevStart,
        prevTo: prevEnd
      }
    }
  });
});

// @desc    Get system activity logs
// @route   GET /api/admin/logs
// @access  Private/Admin (Super Admin only recommended)
const getActivityLogs = asyncHandler(async (req, res) => {
  const pageSize = Number(req.query.limit) || Number(req.query.pageSize) || 20;
  const page = Number(req.query.pageNumber) || Number(req.query.page) || 1;
  const { actionCategory, startDate, endDate, search, orderId, adminId } = req.query;

  const filter = {};
  if (adminId) filter.admin = adminId;
  if (actionCategory) filter['details.actionCategory'] = actionCategory;
  if (orderId) filter.entityId = orderId;
  if (search && search.trim()) {
    const s = search.trim();
    filter.$or = [
      { action: { $regex: s, $options: 'i' } },
      { entityName: { $regex: s, $options: 'i' } },
      { ipAddress: { $regex: s, $options: 'i' } }
    ];
  }
  if (startDate || endDate) {
    filter.createdAt = {};
    if (startDate) filter.createdAt.$gte = new Date(startDate);
    if (endDate) {
      const eDate = new Date(endDate);
      eDate.setHours(23, 59, 59, 999);
      filter.createdAt.$lte = eDate;
    }
  }

  const count = await ActivityLog.countDocuments(filter);
  const logs = await ActivityLog.find(filter)
    .populate('admin', 'firstName lastName email role')
    .sort({ createdAt: -1 })
    .limit(pageSize)
    .skip(pageSize * (page - 1));

  res.json({
    success: true,
    data: logs,
    page,
    pages: Math.ceil(count / pageSize) || 1,
    total: count
  });
});

// @desc    Test email configuration
// @route   POST /api/admin/settings/test-email
// @access  Private/Admin
const testEmailConfig = asyncHandler(async (req, res) => {
  const config = req.body;

  try {
    console.log('🧪 Testing SMTP configuration...', config.host);

    if (!config.host || !config.auth?.user || !config.auth?.pass) {
      return res.status(400).json({
        success: false,
        message: 'Missing SMTP configuration fields'
      });
    }

    // Create a temporary transporter
    const transporter = nodemailer.createTransport({
      host: config.host,
      port: config.port || 587,
      secure: config.secure || false,
      auth: {
        user: config.auth.user,
        pass: config.auth.pass,
      },
      connectionTimeout: 5000 // 5 seconds timeout
    });

    // Verify connection
    await transporter.verify();

    console.log('✅ SMTP Connection Successful!');
    res.json({
      success: true,
      message: 'Connection successful!'
    });

  } catch (error) {
    // console.error('❌ SMTP Connection failed:', error.message);
    res.status(400).json({
      success: false,
      message: 'Connection failed: ' + error.message,
      error: error.message
    });
  }
});

// @desc    Check for new orders
// @route   GET /api/admin/orders/status
// @access  Private/Admin
const checkNewOrders = asyncHandler(async (req, res) => {
  // console.log('📡 [Polling] Checking for new orders...'); // Uncomment to debug polling
  const latestOrder = await Order.findOne().sort({ createdAt: -1 }).select('_id orderNumber createdAt total user');
  const count = await Order.countDocuments();

  res.json({
    success: true,
    data: {
      count,
      latestOrder: latestOrder ? {
        id: latestOrder._id,
        orderNumber: latestOrder.orderNumber,
        createdAt: latestOrder.createdAt,
        total: latestOrder.total,
        user: latestOrder.user // ID only
      } : null
    }
  });
});

// @desc    Reply to a contact message (sends email + marks as replied)
// @route   POST /api/admin/contacts/:id/reply
// @access  Private/Admin
const replyContact = asyncHandler(async (req, res) => {
  const { message } = req.body;
  if (!message || !message.trim()) {
    res.status(400); throw new Error('Reply message is required');
  }

  const contact = await Contact.findById(req.params.id);
  if (!contact) { res.status(404); throw new Error('Contact not found'); }

  // Send email reply
  try {
    await sendEmail({
      to: contact.email,
      subject: `Re: ${contact.subject} — Rerendet Coffee Support`,
      html: `
        <div style="font-family:'Helvetica Neue',Arial,sans-serif;max-width:600px;margin:0 auto;padding:24px;color:#333">
          <h2 style="color:#6F4E37;margin-bottom:4px">Rerendet Coffee</h2>
          <p style="color:#999;font-size:13px;margin-top:0">Support Team</p>
          <hr style="border:none;border-top:1px solid #eee;margin:20px 0"/>
          <p>Dear ${contact.name},</p>
          <p>Thank you for reaching out about <strong>"${contact.subject}"</strong>. Here is our response:</p>
          <div style="margin:20px 0;padding:16px 20px;background:#faf9f6;border-left:4px solid #D4AF37;border-radius:4px">
            <p style="margin:0;white-space:pre-wrap;line-height:1.6">${message}</p>
          </div>
          <p>If you have any further questions, feel free to reply to this email.</p>
          <p style="margin-top:32px;font-size:13px;color:#777">
            Best regards,<br/>
            <strong>The Rerendet Coffee Team</strong>
          </p>
          <hr style="border:none;border-top:1px solid #eee;margin:20px 0"/>
          <p style="font-size:11px;color:#aaa">
            Original message sent on ${new Date(contact.createdAt).toLocaleDateString('en-KE')}:<br/>
            <em>"${contact.message}"</em>
          </p>
        </div>
      `
    });
  } catch (emailErr) {
    console.error('❌ Failed to send reply email:', emailErr.message);
    // Don't block — still mark as replied in DB
  }

  contact.status = 'replied';
  contact.adminResponse = message;
  contact.respondedAt = new Date();
  if (!contact.firstAdminReplyAt) {
    contact.firstAdminReplyAt = new Date();
  }
  await contact.save();

  logActivity(req, 'REPLY_CONTACT', contact.subject, contact._id, { to: contact.email });

  res.json({ success: true, message: 'Reply sent successfully', data: contact });
});

// @desc    Toggle user active/inactive status
// @route   PUT /api/admin/users/:id/status
// @access  Private/Admin
const toggleUserStatus = asyncHandler(async (req, res) => {
  const user = await User.findById(req.params.id);
  if (!user) { res.status(404); throw new Error('User not found'); }

  // Prevent deactivating yourself
  if (user._id.toString() === req.user._id.toString()) {
    res.status(400); throw new Error('You cannot deactivate your own account');
  }

  // Protection rule: cannot lock/deactivate the last remaining admin or super_admin
  if (user.isActive !== false) {
    try {
      await ensureNotLastAdminOrSuperAdmin(user, 'lock or deactivate');
    } catch (e) {
      res.status(e.statusCode || 400);
      throw e;
    }
  }

  user.isActive = !user.isActive;
  await user.save();

  await logActivity(req, 'TOGGLE_USER_STATUS', user.email, user._id, {
    isActive: user.isActive,
    targetRole: user.role,
    targetType: 'user'
  });

  res.json({
    success: true,
    message: `User account ${user.isActive ? 'activated' : 'deactivated'} successfully`,
    data: { _id: user._id, email: user.email, isActive: user.isActive }
  });
});

// @desc    Reset user security (2FA/MFA or Phone) — requires password re-auth & logs + emails affected user
// @route   PATCH /api/admin/users/:id/security-reset  &  POST /api/admin/users/:id/reset-2fa
// @access  Private/Admin (security.reset_2fa)
const resetUserSecurity = asyncHandler(async (req, res) => {
  const type = req.body?.type || 'mfa';
  const password = req.body?.password;

  if (!can(req.user, 'security.reset_2fa')) {
    res.status(403);
    throw new Error('Access denied. Required permission: security.reset_2fa');
  }

  // Verify actor password if supplied directly (in addition to requireRecentReauth)
  if (password) {
    const actorDoc = await User.findById(req.user._id).select('+password');
    if (!actorDoc || !(await actorDoc.comparePassword(password))) {
      res.status(401);
      throw new Error('Incorrect password confirmation');
    }
  }

  const user = await User.findById(req.params.id).select('+twoFactorSecret +twoFactorBackupCodes');

  if (!user) {
    res.status(404);
    throw new Error('User not found');
  }

  if (user._id.toString() === req.user._id.toString()) {
    res.status(400);
    throw new Error('You cannot reset your own 2FA from here. Use your account security settings or a backup code.');
  }

  // Only super_admin can reset another super_admin's 2FA
  if (isSuperAdminRole(user) && !isSuperAdminRole(req.user)) {
    res.status(403);
    throw new Error('Only a Super Admin can reset another Super Admin account.');
  }

  if (type === 'mfa' || type === '2fa') {
    user.twoFactorEnabled = false;
    user.twoFactorSecret = undefined;
    user.twoFactorBackupCodes = [];
    user.verificationCode = undefined;
    user.verificationCodeExpires = undefined;
    user.tokenVersion = (user.tokenVersion || 0) + 1;
  } else if (type === 'phone') {
    user.phone = null;
  } else {
    res.status(400);
    throw new Error('Invalid reset type');
  }

  await user.save({ validateBeforeSave: false });

  await logActivity(req, type === 'phone' ? 'SECURITY_RESET_PHONE' : 'RESET_2FA', user.email, user._id, {
    actionCategory: 'security',
    resetType: type,
    targetRole: user.role,
    targetType: 'user',
    actorEmail: req.user.email,
    actorRole: normalizeRole(req.user)
  });

  // Notify affected user by email on every 2FA reset
  if (type === 'mfa' || type === '2fa') {
    try {
      const settings = await Settings.getSettings().catch(() => null);
      const actorLabel = isSuperAdminRole(req.user) ? 'a Super Admin' : `Admin (${req.user.email})`;
      await sendEmail({
        to: user.email,
        subject: 'Security Notice: Your Two-Factor Authentication Was Reset - Rerendet Coffee',
        html: getSecurityAlertEmail(
          user.firstName,
          `Your Two-Factor Authentication (2FA) was reset by ${actorLabel}. On your next login, you will verify via email code and should set up a new authenticator app immediately.`,
          settings?.store?.logo
        )
      });
    } catch (emailErr) {
      console.error('Failed to email user after 2FA reset:', emailErr.message);
    }
  }

  res.json({
    success: true,
    message: type === 'phone'
      ? `Phone number reset for ${user.email}`
      : `Two-factor authentication reset for ${user.email}. The user has been notified by email.`
  });
});

// @desc    Generate password reset link & OTP code for a user (Admin assistance)
// @route   POST /api/admin/users/:id/generate-password-reset
// @access  Private/Admin
const generateUserPasswordReset = asyncHandler(async (req, res) => {
  // Enforce admin recovery generation limits (5/15m, 10/h, 20/24h)
  const limitCheck = await checkAdminRecoveryLimits(req.user._id);
  if (!limitCheck.allowed) {
    res.status(429);
    throw new Error(limitCheck.message);
  }

  const user = await User.findById(req.params.id).select('+password');

  if (!user) {
    res.status(404);
    throw new Error('User not found');
  }

  // Invalidate any existing pending/verified recoveries for this customer
  await PasswordRecovery.updateMany(
    { userId: user._id, status: { $in: ['PENDING', 'VERIFIED'] } },
    { status: 'REVOKED' }
  );

  // Generate 6-digit numeric OTP code
  const rawCode = crypto.randomInt(100000, 1000000).toString();
  // Generate 32-byte single-use link token
  const rawLinkToken = crypto.randomBytes(32).toString('hex');
  const resetTokenHash = PasswordRecovery.hashToken(rawLinkToken);

  const recoveryId = new mongoose.Types.ObjectId();
  const otpHmac = PasswordRecovery.computeOtpHmac(rawCode, user._id, recoveryId);
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000); // 15 minutes strict

  const recoveryDoc = new PasswordRecovery({
    _id: recoveryId,
    userId: user._id,
    email: user.email.toLowerCase(),
    method: req.body.method === 'LINK' ? 'LINK' : (req.body.method === 'OTP' ? 'OTP' : 'OTP'),
    otpHash: otpHmac,
    resetTokenHash,
    status: 'PENDING',
    expiresAt,
    initiatedBy: 'ADMIN',
    initiatedByAdminId: req.user._id,
    resendCooldownUntil: new Date(Date.now() + 60 * 1000),
    maxAttempts: 5,
    attempts: 0
  });

  await recoveryDoc.save();

  // Backward compatibility on User model
  user.resetPasswordToken = crypto.createHash('sha256').update(rawCode).digest('hex');
  user.resetPasswordExpires = expiresAt;
  user.loginAttempts = 0;
  user.lockUntil = undefined;
  await user.save({ validateBeforeSave: false });

  // Construct reset URL
  const originHeader = req.get('origin') || (req.get('referer') ? new URL(req.get('referer')).origin : null);
  const frontendUrl = (originHeader && !originHeader.includes('/api'))
    ? originHeader
    : (process.env.FRONTEND_URL || ((process.env.NODE_ENV === 'production' || process.env.VERCEL) ? 'https://rerendet-farm.vercel.app' : 'http://localhost:5173'));

  const resetUrl = `${frontendUrl}/reset-password?token=${rawLinkToken}&code=${rawCode}&email=${encodeURIComponent(user.email)}`;

  // Attempt email delivery in background (best effort, do not crash if email fails)
  let emailSent = false;
  let emailError = null;
  try {
    let logoUrl;
    try {
      const settings = await Settings.getSettings();
      logoUrl = settings?.store?.logo;
    } catch (e) {}

    const emailHtml = getResetPasswordEmail(user.firstName || 'Valued Customer', rawCode, logoUrl, resetUrl);
    await sendEmail({
      to: user.email,
      subject: 'Password Reset Request (Customer Care Assistance)',
      html: emailHtml
    });
    emailSent = true;
  } catch (err) {
    emailError = err.message;
    console.error('📧 [Admin Assisted Reset] Email dispatch error:', err.message);
  }

  // Log activity
  await logActivity(req, 'ADMIN_PASSWORD_RESET_GENERATED', user.email, user._id, {
    affectedUser: user.email,
    recoveryId: recoveryDoc._id,
    emailSent,
    expiresIn: '15 minutes'
  });

  res.json({
    success: true,
    message: emailSent
      ? 'Assisted password recovery generated and emailed to customer (valid 15 minutes).'
      : 'Assisted password recovery generated successfully. Valid for 15 minutes.',
    data: {
      userId: user._id,
      email: user.email,
      name: `${user.firstName || ''} ${user.lastName || ''}`.trim() || user.email,
      phone: user.phone || '',
      code: rawCode,
      resetToken: rawLinkToken,
      resetUrl,
      expiresIn: '15 minutes',
      emailSent,
      emailError
    }
  });
});

// @desc    Revoke active customer password recovery (Admin security control)
// @route   POST /api/admin/users/:id/revoke-recovery
// @access  Private/Admin
const revokeUserPasswordRecovery = asyncHandler(async (req, res) => {
  const user = await User.findById(req.params.id);
  if (!user) {
    res.status(404);
    throw new Error('User not found');
  }

  const result = await PasswordRecovery.updateMany(
    { userId: user._id, status: { $in: ['PENDING', 'VERIFIED'] } },
    { status: 'REVOKED' }
  );

  user.resetPasswordToken = undefined;
  user.resetPasswordExpires = undefined;
  await user.save({ validateBeforeSave: false });

  await logActivity(req, 'ADMIN_PASSWORD_RECOVERY_REVOKED', `Revoked active recovery for ${user.email}`, user._id, {
    affectedUser: user.email,
    revokedCount: result.modifiedCount
  });

  res.json({
    success: true,
    message: `Active recovery revoked for ${user.email}. Customer cannot use previous recovery codes or links.`,
    data: { revokedCount: result.modifiedCount }
  });
});

// @desc    Get customer recovery history (Admin inspection)
// @route   GET /api/admin/users/:id/recovery-history
// @access  Private/Admin
const getUserRecoveryHistory = asyncHandler(async (req, res) => {
  const user = await User.findById(req.params.id);
  if (!user) {
    res.status(404);
    throw new Error('User not found');
  }

  const history = await PasswordRecovery.find({ userId: user._id })
    .select('-otpHash -resetTokenHash -recoveryAuthTokenHash')
    .sort({ createdAt: -1 })
    .limit(20)
    .lean();

  res.json({
    success: true,
    data: history
  });
});

// @desc    Get customer active sessions (Admin inspection)
// @route   GET /api/admin/users/:id/sessions
// @access  Private/Admin
const getUserSessions = asyncHandler(async (req, res) => {
  const user = await User.findById(req.params.id);
  if (!user) {
    res.status(404);
    throw new Error('User not found');
  }

  const sessions = await CustomerSession.find({ userId: user._id })
    .sort({ lastActivity: -1 })
    .limit(30)
    .lean();

  res.json({
    success: true,
    data: sessions
  });
});

// @desc    Revoke customer session(s) (Admin control)
// @route   DELETE /api/admin/users/:id/sessions/:sessionId
// @access  Private/Admin
const revokeUserSession = asyncHandler(async (req, res) => {
  const { id, sessionId } = req.params;
  const user = await User.findById(id);
  if (!user) {
    res.status(404);
    throw new Error('User not found');
  }

  if (sessionId === 'all') {
    await CustomerSession.updateMany(
      { userId: user._id, isRevoked: false },
      { isRevoked: true, revokedAt: new Date() }
    );
    await User.findByIdAndUpdate(user._id, { $inc: { tokenVersion: 1 } });
    await logActivity(req, 'ADMIN_REVOKE_ALL_SESSIONS', `Revoked all sessions for ${user.email}`, user._id);
    return res.json({ success: true, message: `All active sessions revoked for ${user.email}` });
  }

  const session = await CustomerSession.findOneAndUpdate(
    { _id: sessionId, userId: user._id },
    { isRevoked: true, revokedAt: new Date() },
    { new: true }
  );

  if (!session) {
    res.status(404);
    throw new Error('Session not found');
  }

  await logActivity(req, 'ADMIN_REVOKE_SESSION', `Revoked session ${sessionId} for ${user.email}`, user._id);

  res.json({
    success: true,
    message: `Session revoked successfully for ${user.email}`
  });
});

// @desc    Get quick admin overview (for header/sidebar badges)
// @route   GET /api/admin/overview
// @access  Private/Admin
const getAdminOverview = asyncHandler(async (req, res) => {
  const [
    pendingOrders,
    lowStockCount,
    unreadContacts,
    totalUsers
  ] = await Promise.all([
    Order.countDocuments({ paymentStatus: 'pending' }),
    Product.countDocuments({ 'inventory.stock': { $lte: 10 }, isActive: true }),
    Contact.countDocuments({ status: 'new' }),
    User.countDocuments({ userType: 'customer' })
  ]);

  res.json({
    success: true,
    data: { pendingOrders, lowStockCount, unreadContacts, totalUsers }
  });
});


// ─────────────────────────────────────────────────────────────────────────────
// EXTENDED REPORTS — Abandoned Carts, Refunds, Customers, Low Stock, Coupons
// ─────────────────────────────────────────────────────────────────────────────

// @desc    Get abandoned cart report
// @route   GET /api/admin/reports/abandoned-carts
// @access  Private/Admin
const getAbandonedCartsReport = asyncHandler(async (req, res) => {
  const CheckoutDraft = (await import('../models/CheckoutDraft.js').catch(() => null))?.default;
  const { startDate, endDate, dateFilter } = resolveReportDateRange(req.query, 'all');
  const draftDateFilter = startDate ? { updatedAt: { $gte: startDate, $lte: endDate } } : {};

  const [pendingOrders, checkoutDrafts, totalOrders, totalPaid] = await Promise.all([
    Order.find({
      ...dateFilter,
      $or: [{ paymentStatus: 'pending' }, { status: 'pending_payment' }],
      orderStatus: 'open'
    })
      .populate({ path: 'user', select: 'firstName lastName email' })
      .sort({ createdAt: -1 })
      .lean(),
    CheckoutDraft ? CheckoutDraft.find(draftDateFilter).sort({ updatedAt: -1 }).lean() : Promise.resolve([]),
    Order.countDocuments(dateFilter),
    Order.countDocuments({ ...dateFilter, paymentStatus: 'paid' })
  ]);

  const abandonedCount = pendingOrders.length + checkoutDrafts.length;
  const abandonedRevenue = pendingOrders.reduce((s, o) => s + (Number(o.total) || 0), 0);
  const denominator = totalOrders + checkoutDrafts.length;
  const cartAbandonmentRate = denominator > 0 ? Number(((abandonedCount / denominator) * 100).toFixed(1)) : 0;

  // Group by day
  const dailyMap = {};
  for (const o of pendingOrders) {
    try {
      const key = new Date(o.createdAt).toISOString().split('T')[0];
      if (!dailyMap[key]) dailyMap[key] = { date: key, count: 0, value: 0 };
      dailyMap[key].count += 1;
      dailyMap[key].value += Number(o.total) || 0;
    } catch { }
  }
  for (const d of checkoutDrafts) {
    try {
      const key = new Date(d.updatedAt || Date.now()).toISOString().split('T')[0];
      if (!dailyMap[key]) dailyMap[key] = { date: key, count: 0, value: 0 };
      dailyMap[key].count += 1;
    } catch { }
  }
  const dailyAbandoned = Object.values(dailyMap).sort((a, b) => a.date.localeCompare(b.date));

  // Recent 10 abandoned
  const recentFromOrders = pendingOrders.slice(0, 10).map(o => ({
    orderId: o._id,
    orderNumber: o.orderNumber,
    customerName: o.contact?.name || (o.user ? `${o.user.firstName || ''} ${o.user.lastName || ''}`.trim() : (o.shippingAddress?.firstName || 'Guest')),
    email: o.contact?.email || o.user?.email || o.shippingAddress?.email || (o.contact?.phone ? `+${o.contact.phone.slice(0, 5)}•••${o.contact.phone.slice(-3)}` : '—'),
    total: Number(o.total) || 0,
    items: (o.items || []).length,
    createdAt: o.createdAt
  }));

  const recentFromDrafts = checkoutDrafts.slice(0, 10).map((d, idx) => ({
    orderId: `draft-${idx}`,
    orderNumber: 'DRAFT',
    customerName: d.name || 'Guest Draft',
    email: d.phone ? `+${String(d.phone).slice(0, 5)}•••${String(d.phone).slice(-3)}${d.contactConsent ? ' (SMS Consent)' : ''}` : '—',
    total: 0,
    items: 0,
    createdAt: d.updatedAt
  }));

  const recentAbandoned = [...recentFromOrders, ...recentFromDrafts]
    .sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0))
    .slice(0, 10);

  res.json({
    success: true,
    data: {
      abandonedCount,
      abandonedRevenue,
      cartAbandonmentRate,
      checkoutCompletionRate: totalOrders > 0
        ? Number(((totalPaid / totalOrders) * 100).toFixed(1))
        : 0,
      dailyAbandoned,
      recentAbandoned
    }
  });
});

// @desc    Get refunds & failed payments report
// @route   GET /api/admin/reports/payments
// @access  Private/Admin
const getPaymentsReport = asyncHandler(async (req, res) => {
  const { dateFilter, prevDateFilter } = resolveReportDateRange(req.query, 'all');

  const [allOrders, prevOrders] = await Promise.all([
    Order.find(dateFilter)
      .populate({ path: 'user', select: 'firstName lastName email' })
      .sort({ createdAt: -1 })
      .lean(),
    prevDateFilter
      ? Order.find(prevDateFilter).select('paymentStatus total').lean()
      : Promise.resolve([])
  ]);

  const paid = allOrders.filter(o => o.paymentStatus === 'paid');
  const pending = allOrders.filter(o => o.paymentStatus === 'pending');
  const failed = allOrders.filter(o => o.paymentStatus === 'failed' || o.paymentStatus === 'expired');
  const refunded = allOrders.filter(o => o.paymentStatus === 'refunded');

  const prevPaid = prevOrders.filter(o => o.paymentStatus === 'paid');
  const prevPending = prevOrders.filter(o => o.paymentStatus === 'pending');
  const prevFailed = prevOrders.filter(o => o.paymentStatus === 'failed' || o.paymentStatus === 'expired');
  const prevRefunded = prevOrders.filter(o => o.paymentStatus === 'refunded');

  const totalRevenue = paid.reduce((s, o) => s + (Number(o.total) || 0), 0);
  const refundedAmount = refunded.reduce((s, o) => s + (Number(o.total) || 0), 0);
  const prevRevenue = prevPaid.reduce((s, o) => s + (Number(o.total) || 0), 0);

  const methodLabels = {
    mpesa: 'M-Pesa STK',
    'mpesa-stk': 'M-Pesa STK',
    paybill: 'M-Pesa Paybill',
    card: 'Card',
    cash_on_delivery: 'Cash on Delivery',
    cod: 'Cash on Delivery',
    bank_transfer: 'Bank Transfer'
  };

  // Payment method breakdown
  const methodMap = {};
  for (const o of paid) {
    const raw = String(o.paymentMethod || 'unknown').toLowerCase();
    const label = methodLabels[raw] || (o.paymentMethod || 'Other');
    if (!methodMap[label]) methodMap[label] = { name: label, count: 0, revenue: 0 };
    methodMap[label].count += 1;
    methodMap[label].revenue += Number(o.total) || 0;
  }
  const paymentMethods = Object.values(methodMap).sort((a, b) => b.revenue - a.revenue);

  // Monthly trend
  const monthlyMap = {};
  for (const o of allOrders) {
    try {
      const d = new Date(o.createdAt);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      if (!monthlyMap[key]) monthlyMap[key] = { month: key, paid: 0, failed: 0, refunded: 0, pending: 0 };
      const bucket = o.paymentStatus === 'expired' ? 'failed' : o.paymentStatus;
      monthlyMap[key][bucket] = (monthlyMap[key][bucket] || 0) + 1;
    } catch { }
  }
  const monthlyTrend = Object.values(monthlyMap).sort((a, b) => a.month.localeCompare(b.month));

  res.json({
    success: true,
    data: {
      summary: {
        totalOrders: allOrders.length,
        paid: paid.length,
        pending: pending.length,
        failed: failed.length,
        refunded: refunded.length,
        totalRevenue,
        refundedAmount,
        failureRate: allOrders.length > 0
          ? Number(((failed.length / allOrders.length) * 100).toFixed(1))
          : 0,
        refundRate: paid.length > 0
          ? Number(((refunded.length / paid.length) * 100).toFixed(1))
          : 0,
        trends: {
          paid: calcPctTrend(paid.length, prevPaid.length),
          revenue: calcPctTrend(totalRevenue, prevRevenue),
          failed: calcPctTrend(failed.length, prevFailed.length),
          refunded: calcPctTrend(refunded.length, prevRefunded.length),
          pending: calcPctTrend(pending.length, prevPending.length)
        }
      },
      paymentMethods,
      monthlyTrend,
      recentRefunds: refunded.slice(0, 10).map(o => ({
        orderId: o._id,
        orderNumber: o.orderNumber,
        customer: resolveOrderCustomerName(o),
        amount: Number(o.total) || 0,
        method: methodLabels[String(o.paymentMethod || '').toLowerCase()] || o.paymentMethod || '—',
        date: o.updatedAt || o.createdAt
      })),
      recentFailed: failed.slice(0, 10).map(o => ({
        orderId: o._id,
        orderNumber: o.orderNumber,
        customer: resolveOrderCustomerName(o),
        amount: Number(o.total) || 0,
        method: methodLabels[String(o.paymentMethod || '').toLowerCase()] || o.paymentMethod || '—',
        date: o.createdAt
      }))
    }
  });
});

// @desc    Get new vs returning customers report
// @route   GET /api/admin/reports/customers
// @access  Private/Admin
const getCustomersReport = asyncHandler(async (req, res) => {
  const { dateFilter, prevDateFilter } = resolveReportDateRange(req.query, 'all');

  const [allOrders, prevPeriodOrders] = await Promise.all([
    Order.find({ ...dateFilter, paymentStatus: { $in: ['paid', 'pending'] } })
      .populate({ path: 'user', select: 'firstName lastName email createdAt' })
      .lean(),
    prevDateFilter
      ? Order.find({ ...prevDateFilter, paymentStatus: { $in: ['paid', 'pending'] } })
          .select('user contact shippingAddress guestTokenHash total')
          .lean()
      : Promise.resolve([])
  ]);

  // Compute previous period customer metrics for % trend badges
  const prevMap = {};
  for (const o of prevPeriodOrders) {
    const id = (
      o.user?._id || o.user || o.contact?.phone || o.shippingAddress?.phone || o.guestTokenHash || o._id
    ).toString();
    if (!prevMap[id]) prevMap[id] = { count: 0, spent: 0 };
    prevMap[id].count += 1;
    prevMap[id].spent += Number(o.total) || 0;
  }
  const prevList = Object.values(prevMap);
  const prevTotal = prevList.length;
  const prevNew = prevList.filter(c => c.count === 1).length;
  const prevReturning = prevList.filter(c => c.count > 1).length;
  const prevRev = prevPeriodOrders.reduce((s, o) => s + (Number(o.total) || 0), 0);
  const prevClv = prevTotal > 0 ? prevRev / prevTotal : 0;
  const prevRetRate = prevTotal > 0 ? (prevReturning / prevTotal) * 100 : 0;

  // Group orders by customer (userId or guest phone/guestTokenHash)
  const customerOrdersMap = {};
  for (const o of allOrders) {
    const id = (
      o.user?._id ||
      o.user ||
      o.contact?.phone ||
      o.shippingAddress?.phone ||
      o.guestTokenHash ||
      o._id
    ).toString();
    if (!customerOrdersMap[id]) {
      const guestName = o.contact?.name ||
        `${o.shippingAddress?.firstName || ''} ${o.shippingAddress?.lastName || ''}`.trim() ||
        'Guest Buyer';
      customerOrdersMap[id] = {
        id,
        name: o.user ? `${o.user.firstName || ''} ${o.user.lastName || ''}`.trim() : guestName,
        email: o.user?.email || o.contact?.email || o.shippingAddress?.email || '—',
        joinedAt: o.user?.createdAt || o.createdAt,
        orders: [],
        totalSpent: 0
      };
    }
    customerOrdersMap[id].orders.push(o);
    customerOrdersMap[id].totalSpent += Number(o.total) || 0;
  }

  const customers = Object.values(customerOrdersMap);
  const newCustomers = customers.filter(c => c.orders.length === 1);
  const returningCustomers = customers.filter(c => c.orders.length > 1);
  const totalCustomers = customers.length;

  // Average orders per customer
  const avgOrdersPerCustomer = totalCustomers > 0
    ? Number((allOrders.length / totalCustomers).toFixed(1))
    : 0;

  // CLV (Customer Lifetime Value)
  const totalRevenue = allOrders.reduce((s, o) => s + (Number(o.total) || 0), 0);
  const clv = totalCustomers > 0 ? Number((totalRevenue / totalCustomers).toFixed(0)) : 0;
  const returningClv = returningCustomers.length > 0
    ? Number((returningCustomers.reduce((s, c) => s + c.totalSpent, 0) / returningCustomers.length).toFixed(0))
    : 0;

  // Monthly new customers
  const allUsers = await User.find({ userType: { $ne: 'admin' } })
    .select('firstName lastName email createdAt')
    .sort({ createdAt: -1 })
    .lean();

  const monthlyNew = {};
  for (const u of allUsers) {
    try {
      const d = new Date(u.createdAt);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
      monthlyNew[key] = (monthlyNew[key] || 0) + 1;
    } catch { }
  }
  const newCustomerTrend = Object.entries(monthlyNew)
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([month, count]) => ({ month, count }));

  // Top returning customers
  const topReturning = returningCustomers
    .sort((a, b) => b.orders.length - a.orders.length)
    .slice(0, 8)
    .map(c => ({ name: c.name, email: c.email, orders: c.orders.length, spent: c.totalSpent }));

  res.json({
    success: true,
    data: {
      summary: {
        total: totalCustomers,
        new: newCustomers.length,
        returning: returningCustomers.length,
        newRate: totalCustomers > 0 ? Number(((newCustomers.length / totalCustomers) * 100).toFixed(1)) : 0,
        returningRate: totalCustomers > 0 ? Number(((returningCustomers.length / totalCustomers) * 100).toFixed(1)) : 0,
        avgOrdersPerCustomer,
        clv,
        returningClv,
        retentionRate: totalCustomers > 0 ? Number(((returningCustomers.length / totalCustomers) * 100).toFixed(1)) : 0,
        trends: {
          total: calcPctTrend(totalCustomers, prevTotal),
          new: calcPctTrend(newCustomers.length, prevNew),
          returning: calcPctTrend(returningCustomers.length, prevReturning),
          clv: calcPctTrend(clv, prevClv),
          retentionRate: calcPctTrend(totalCustomers > 0 ? (returningCustomers.length / totalCustomers) * 100 : 0, prevRetRate)
        }
      },
      newCustomerTrend,
      topReturning,
      totalRegistered: allUsers.length
    }
  });
});

// @desc    Get low stock & inventory report
// @route   GET /api/admin/reports/inventory
// @access  Private/Admin
const getInventoryReport = asyncHandler(async (req, res) => {
  const products = await Product.find()
    .populate({ path: 'categoryId', select: 'name slug' })
    .lean();

  const getPhysicalStock = (p) => Number(p.inventory?.physicalStock ?? p.inventory?.stock ?? p.stock ?? 0);
  const getReservedStock = (p) => Number(p.inventory?.reservedStock ?? 0);
  const getAvailableStock = (p) => Math.max(0, getPhysicalStock(p) - getReservedStock(p));
  const getThreshold = (p) => Number(p.inventory?.lowStockThreshold ?? 10);
  const getUnitPrice = (p) => Number(p.sizes?.[0]?.price ?? p.price ?? 0);
  const getCategoryName = (p) => p.categoryId?.name || p.category || 'Uncategorized';

  const stockList = products
    .map(p => {
      const stock = getAvailableStock(p);
      const physicalStock = getPhysicalStock(p);
      const reservedStock = getReservedStock(p);
      const threshold = getThreshold(p);
      const price = getUnitPrice(p);
      return {
        id: p._id,
        name: p.name,
        category: getCategoryName(p),
        stock,
        physicalStock,
        reservedStock,
        lowStockThreshold: threshold,
        price,
        inventoryValue: price * physicalStock,
        status: stock <= 0 ? 'out' : stock <= threshold ? 'low' : 'ok'
      };
    })
    .sort((a, b) => a.stock - b.stock);

  const inStock = stockList.filter(p => p.status === 'ok');
  const lowStock = stockList.filter(p => p.status === 'low');
  const outOfStock = stockList.filter(p => p.status === 'out');
  const totalInventoryValue = stockList.reduce((s, p) => s + p.inventoryValue, 0);

  res.json({
    success: true,
    data: {
      summary: {
        total: products.length,
        inStock: inStock.length,
        lowStock: lowStock.length,
        outOfStock: outOfStock.length,
        totalInventoryValue
      },
      stockList,
      lowStockItems: lowStock,
      outOfStockItems: outOfStock
    }
  });
});

// @desc    Get coupon usage report
// @route   GET /api/admin/reports/coupons
// @access  Private/Admin
const getCouponsReport = asyncHandler(async (req, res) => {
  const { dateFilter } = resolveReportDateRange(req.query, 'all');

  const ordersWithCoupons = await Order.find({
    ...dateFilter,
    couponCode: { $exists: true, $nin: [null, ''] }
  })
    .populate({ path: 'user', select: 'firstName lastName email' })
    .lean();

  // Group by coupon code
  const couponMap = {};
  for (const o of ordersWithCoupons) {
    const code = String(o.couponCode || '').trim().toUpperCase();
    if (!code) continue;
    const discountVal = Number(o.discountAmount || o.discount || 0);
    if (!couponMap[code]) couponMap[code] = { code, uses: 0, totalDiscount: 0, totalRevenue: 0, orders: [] };
    couponMap[code].uses += 1;
    couponMap[code].totalDiscount += discountVal;
    couponMap[code].totalRevenue += Number(o.total) || 0;
    couponMap[code].orders.push({
      orderNumber: o.orderNumber,
      customer: resolveOrderCustomerName(o),
      discount: discountVal,
      total: Number(o.total) || 0,
      date: o.createdAt
    });
  }

  const coupons = Object.values(couponMap).sort((a, b) => b.uses - a.uses);
  const totalDiscountGiven = coupons.reduce((s, c) => s + c.totalDiscount, 0);
  const totalCouponRevenue = coupons.reduce((s, c) => s + c.totalRevenue, 0);
  const totalCouponsUsed = coupons.reduce((s, c) => s + c.uses, 0);

  res.json({
    success: true,
    data: {
      summary: {
        totalCouponsUsed,
        uniqueCodes: coupons.length,
        totalDiscountGiven,
        totalCouponRevenue
      },
      coupons: coupons.map(c => ({ ...c, orders: c.orders.slice(0, 5) }))
    }
  });
});

// @desc    Export orders as CSV
// @route   GET /api/admin/export/orders
// @access  Private/Admin
const exportOrdersCSV = asyncHandler(async (req, res) => {
  const { from, to, status } = req.query;
  const filter = {};
  if (status) filter.paymentStatus = status;
  if (from || to) {
    filter.createdAt = {};
    if (from) filter.createdAt.$gte = new Date(from);
    if (to) filter.createdAt.$lte = new Date(to);
  }

  const orders = await Order.find(filter)
    .populate({ path: 'user', select: 'firstName lastName email phone' })
    .lean();

  const escCSV = (val) => {
    const str = String(val ?? '');
    return str.includes(',') || str.includes('"') || str.includes('\n')
      ? `"${str.replace(/"/g, '""')}"`
      : str;
  };

  const headers = ['Order #', 'Date', 'Customer', 'Email', 'Phone', 'Items', 'Subtotal', 'Shipping', 'Discount', 'Total', 'Payment Method', 'Payment Status', 'Fulfillment Status', 'Coupon', 'Town', 'County'];
  const rows = orders.map(o => [
    o.orderNumber || o._id,
    o.createdAt ? new Date(o.createdAt).toLocaleDateString('en-KE') : '',
    o.user ? `${o.user.firstName} ${o.user.lastName}` : o.shippingAddress?.firstName + ' ' + o.shippingAddress?.lastName,
    o.user?.email || o.shippingAddress?.email || '',
    o.user?.phone || o.shippingAddress?.phone || '',
    (o.items || []).length,
    o.subtotal || 0,
    o.shippingCost || 0,
    o.discountAmount || 0,
    o.total || 0,
    o.paymentMethod || '',
    o.paymentStatus || '',
    o.fulfillmentStatus || '',
    o.couponCode || '',
    o.shippingAddress?.town || '',
    o.shippingAddress?.county || ''
  ].map(escCSV));

  const csv = [headers.join(','), ...rows.map(r => r.join(','))].join('\n');

  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="rerendet-orders-${new Date().toISOString().split('T')[0]}.csv"`);
  res.send(csv);
});

// @desc    Export customers as CSV
// @route   GET /api/admin/export/customers
// @access  Private/SuperAdmin
const exportCustomersCSV = asyncHandler(async (req, res) => {
  // Security & Audit: Require Super Admin role for PII Export
  const userRole = req.user?.role || req.user?.userType;
  if (!['super-admin', 'superadmin'].includes(String(userRole).toLowerCase())) {
    res.status(403);
    throw new Error('Customer PII exports are restricted to Super Admin role only.');
  }

  const users = await User.find({ userType: { $ne: 'admin' } })
    .select('firstName lastName email phone createdAt lastLoginAt isVerified')
    .lean();

  await logActivity(req, 'EXPORT_CUSTOMER_PII', `Exported PII CSV containing ${users.length} customer records`);

  const orders = await Order.find({ paymentStatus: { $in: ['paid', 'pending'] } })
    .select('user total')
    .lean();

  const spendMap = {};
  const orderCountMap = {};
  for (const o of orders) {
    const id = (o.user || '').toString();
    spendMap[id] = (spendMap[id] || 0) + (Number(o.total) || 0);
    orderCountMap[id] = (orderCountMap[id] || 0) + 1;
  }

  const escCSV = (val) => {
    const str = String(val ?? '');
    return str.includes(',') || str.includes('"') || str.includes('\n')
      ? `"${str.replace(/"/g, '""')}"`
      : str;
  };

  const headers = ['Name', 'Email', 'Phone', 'Registered', 'Last Login', 'Verified', 'Total Orders', 'Total Spent (KES)'];
  const rows = users.map(u => {
    const id = u._id.toString();
    return [
      `${u.firstName} ${u.lastName}`,
      u.email,
      u.phone || '',
      u.createdAt ? new Date(u.createdAt).toLocaleDateString('en-KE') : '',
      u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleDateString('en-KE') : '',
      u.isVerified ? 'Yes' : 'No',
      orderCountMap[id] || 0,
      spendMap[id] || 0
    ].map(escCSV);
  });

  const csv = [headers.join(','), ...rows.map(r => r.join(','))].join('\n');

  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="rerendet-customers-${new Date().toISOString().split('T')[0]}.csv"`);
  res.send(csv);
});

// @desc    Get payment transactions ledger logs
// @route   GET /api/admin/payments
// @access  Private/Admin
const getPaymentTransactions = asyncHandler(async (req, res) => {
  const { page = 1, limit = 10, search, provider, status } = req.query;
  const skip = (parseInt(page) - 1) * parseInt(limit);

  let filter = {};

  if (provider && provider !== 'all') {
    filter.provider = provider.toUpperCase();
  }

  if (status && status !== 'all') {
    filter.status = status.toUpperCase();
  }

  if (search) {
    filter.$or = [
      { transactionId: { $regex: search, $options: 'i' } },
      { checkoutRequestId: { $regex: search, $options: 'i' } },
      { mpesaReceiptNumber: { $regex: search, $options: 'i' } },
      { 'metadata.phoneNumber': { $regex: search, $options: 'i' } },
      { 'metadata.mpesaPhoneNumber': { $regex: search, $options: 'i' } }
    ];
  }

  try {
    const [transactions, total, statsAggregation, callbackCount, callbackAttention] = await Promise.all([
      PaymentTransaction.find(filter)
        .select('-rawResponse')
        .populate({
          path: 'order',
          select: 'orderNumber total paymentStatus shippingAddress.email shippingAddress.phone',
          populate: { path: 'user', select: 'firstName lastName email' }
        })
        .populate('user', 'firstName lastName email')
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(parseInt(limit))
        .lean(),
      PaymentTransaction.countDocuments(filter),
      PaymentTransaction.aggregate([
        {
          $group: {
            _id: '$status',
            count: { $sum: 1 },
            volume: { $sum: '$amount' }
          }
        }
      ]),
      MpesaCallback.countDocuments({ status: { $in: ['UNMATCHED', 'REVIEW'] } }),
      MpesaCallback.find({ status: { $in: ['UNMATCHED', 'REVIEW'] } })
        .sort({ lastReceivedAt: -1 })
        .limit(10)
        .select('checkoutRequestId merchantRequestId status deliveryCount lastReceivedAt lastError')
        .lean()
    ]);

    // Format stats matching the frontend requirements
    const stats = {
      total: 0,
      success: 0,
      pending: 0,
      failed: 0,
      totalVolume: 0
    };

    statsAggregation.forEach(group => {
      const statusKey = group._id?.toUpperCase();
      const count = group.count || 0;
      stats.total += count;

      if (statusKey === 'SUCCESS' || statusKey === 'PAID') {
        stats.success += count;
        stats.totalVolume += group.volume || 0;
      } else if (['PENDING', 'INITIATING', 'PROCESSING', 'UNKNOWN', 'RECONCILIATION_REQUIRED'].includes(statusKey)) {
        stats.pending += count;
      } else if (statusKey === 'FAILED' || statusKey === 'CANCELLED') {
        stats.failed += count;
      }
    });

    res.json({
      success: true,
      data: {
        transactions,
        stats,
        attention: {
          callbackCount,
          callbacks: callbackAttention
        },
        totalTransactions: total,
        pagination: {
          current: parseInt(page),
          page: parseInt(page),
          pages: Math.ceil(total / limit),
          total
        }
      }
    });
  } catch (error) {
    res.status(500);
    throw new Error('Failed to fetch payment transaction logs: ' + error.message);
  }
});

// @desc    Manually mark order as paid
// @route   POST /api/admin/orders/:id/manual-override
// @access  Private/Admin
const manualPaymentOverride = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { reason, referenceId, method = 'MPESA' } = req.body;

  if (!reason) {
    res.status(400);
    throw new Error('Please provide a reason for the manual payment override');
  }

  const order = await Order.findById(id);
  if (!order) {
    res.status(404);
    throw new Error('Order not found');
  }

  if (order.paymentStatus === 'paid') {
    res.status(400);
    throw new Error('Order is already marked as paid');
  }

  const overrideTxId = referenceId || `MANUAL-${Date.now()}`;

  // 1. Update order payment status
  order.paymentStatus = 'paid';
  order.transactionId = overrideTxId;
  order.orderEvents.push({
    status: 'PAYMENT_CONFIRMED',
    note: `Manually marked as PAID by Admin: ${req.user.email}. Reason: ${reason}. Ref: ${overrideTxId}`,
    user: req.user._id
  });
  await order.save();

  // 2. Create successful Transaction Record
  await PaymentTransaction.create({
    order: order._id,
    provider: method.toUpperCase(),
    transactionId: overrideTxId,
    amount: order.total,
    currency: 'KES',
    status: 'SUCCESS',
    rawResponse: { manualOverride: true, reason, adminId: req.user._id },
    metadata: { reason, overriddenBy: req.user.email, date: new Date() }
  });

  // 3. Log administrative action in ActivityLog
  await logActivity(req, 'MANUAL_PAYMENT_OVERRIDE', `Manually marked order #${order.orderNumber} as paid. Reason: ${reason}`, order._id);

  // Send admin notification for newly confirmed paid order
  try {
    const { sendNewOrderAdminAlert } = await import('../utils/adminNotificationService.js');
    await sendNewOrderAdminAlert(order);
  } catch (alertErr) {
    console.error('❌ Failed to send admin alert on manual override:', alertErr.message);
  }

  res.json({
    success: true,
    message: 'Order manually overridden and marked as paid successfully',
    data: order
  });
});

// @desc    Confirm manual Paybill payment against bank/SMS record
// @route   POST /api/admin/orders/:id/confirm-payment
// @access  Private/Admin
const confirmPayment = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { mpesaCode, amountReceived } = req.body;

  const order = await Order.findById(id).populate('user', 'firstName lastName email phone');
  if (!order) {
    return res.status(404).json({
      success: false,
      message: 'Order not found'
    });
  }

  // Support marking Cash on Delivery (COD) orders as paid (e.g. upon delivery)
  if (order.paymentMethod === 'cod') {
    if (order.orderStatus === 'cancelled') {
      return res.status(400).json({
        success: false,
        message: 'Cannot confirm payment on a cancelled order'
      });
    }

    const codAmount = amountReceived !== undefined && amountReceived !== null && amountReceived !== ''
      ? parseFloat(amountReceived)
      : order.total;

    if (isNaN(codAmount) || codAmount <= 0) {
      return res.status(400).json({
        success: false,
        message: 'Amount received must be a positive number'
      });
    }

    const cleanCode = mpesaCode ? String(mpesaCode).trim().toUpperCase() : undefined;
    const receiptNumber =
      order.receipt?.receiptNumber && /^#?REC-/i.test(String(order.receipt.receiptNumber))
        ? String(order.receipt.receiptNumber).replace(/^#/, '').toUpperCase()
        : generateReceiptNumber(order.orderNumber);

    order.paymentStatus = 'paid';
    order.paymentConfirmation = {
      mpesaCode: cleanCode,
      amountReceived: codAmount,
      confirmedBy: req.user._id,
      confirmedAt: new Date()
    };
    order.paymentConfirmations.push({
      mpesaCode: cleanCode || `COD-${order.orderNumber}`,
      amountReceived: codAmount,
      confirmedBy: req.user._id,
      confirmedAt: new Date(),
      receiptNumber
    });
    order.receipt = {
      receiptNumber,
      issueDate: new Date(),
      paymentType: 'full',
      amountReceived: codAmount,
      outstandingBalance: 0,
      generatedAt: new Date()
    };
    order.orderEvents.push({
      status: 'PAYMENT_CONFIRMED',
      note: `Cash on Delivery payment confirmed by admin ${req.user.email || 'Admin'}. Amount: KES ${codAmount}${cleanCode ? ` (Ref: ${cleanCode})` : ''}. Receipt #${receiptNumber}`,
      user: req.user._id
    });

    try {
      await order.save();
    } catch (saveErr) {
      if (saveErr.code === 11000 || saveErr.message?.includes('duplicate key')) {
        return res.status(409).json({
          success: false,
          message: `M-Pesa confirmation code ${cleanCode} is already registered on another order.`
        });
      }
      throw saveErr;
    }

    await logActivity(req, 'COD_PAYMENT_CONFIRMED', `Confirmed COD payment of KES ${codAmount} for order #${order.orderNumber}`, order._id);

    broadcastOrderUpdate(order);

    return res.json({
      success: true,
      message: 'Cash on Delivery payment confirmed successfully',
      data: order
    });
  }

  // Validate Paybill / M-Pesa order rules and verify through unified ledger
  try {
    const result = await verifyManualPaymentReport({
      orderId: order._id,
      cleanCode: mpesaCode,
      amountReceived,
      adminUser: req.user,
      notes: req.body.notes || ''
    });

    if (result?.order) {
      broadcastOrderUpdate(result.order);
    }

    return res.json({
      success: true,
      message: result.message,
      data: result.order
    });
  } catch (err) {
    return res.status(err.status || 400).json({
      success: false,
      message: err.message
    });
  }
});

// @desc    Reject unverified Paybill M-Pesa transaction code (up to 3 attempts; auto-cancels & releases stock on 3rd)
// @route   POST /api/admin/orders/:id/reject-payment
// @access  Private/Admin (payments:verify)
const rejectPaymentReport = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { reason, cancelImmediately = false } = req.body || {};

  try {
    const result = await rejectManualPaymentReport({
      orderId: id,
      reason,
      cancelImmediately: Boolean(cancelImmediately),
      adminUser: req.user
    });

    await logActivity(
      req,
      result.cancelled ? 'ORDER_CANCELLED_INVALID_PAYMENT' : 'PAYMENT_CODE_REJECTED',
      result.message,
      result.order?._id
    );

    return res.json({
      success: true,
      cancelled: result.cancelled,
      rejectionCount: result.rejectionCount,
      attemptsRemaining: result.attemptsRemaining,
      message: result.message,
      data: result.order
    });
  } catch (err) {
    return res.status(err.status || 400).json({
      success: false,
      message: err.message
    });
  }
});

// @desc    Get unified Paybill financial ledger and queue view
// @route   GET /api/admin/paybill
// @access  Private/Admin (payments:verify or orders:manage)
const getPaybillLedger = asyncHandler(async (req, res) => {
  const [
    pendingReports,
    verifiedPayments,
    partialOrders,
    unmatchedC2B,
    reviews
  ] = await Promise.all([
    Order.find({ paymentStatus: 'payment_reported' })
      .select('orderNumber total totalPaid outstandingBalance paymentReporting createdAt reservationExpiresAt')
      .lean(),
    VerifiedPayment.find().sort({ verifiedAt: -1 }).limit(100).lean(),
    Order.find({ paymentStatus: 'partially_paid' })
      .select('orderNumber total totalPaid outstandingBalance paymentConfirmations')
      .lean(),
    MpesaCallback.find({ callbackType: 'C2B_CONFIRMATION', status: { $in: ['UNMATCHED', 'REVIEW'] } })
      .sort({ createdAt: -1 })
      .lean(),
    PaymentTransaction.find({ reconciliationState: { $in: ['REVIEW', 'DUPLICATE_PAYMENT', 'AMOUNT_MISMATCH', 'PAID_AFTER_CANCEL', 'EXCESS_PAYMENT'] } })
      .sort({ updatedAt: -1 })
      .lean()
  ]);

  res.json({
    success: true,
    data: {
      pendingReports,
      verifiedPayments,
      partialOrders,
      unmatchedC2B,
      reviews
    }
  });
});

// @desc    Download Official Digital Payment Receipt (PDF) for Admin
// @route   GET /api/admin/orders/:id/receipt
// @access  Private/Admin
const downloadAdminOrderReceipt = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const order = await Order.findById(id).populate('user', 'firstName lastName email');

  if (!order) {
    return res.status(404).json({
      success: false,
      message: 'Order not found'
    });
  }

  const hasVerifiedPayment = order.paymentStatus === 'paid' ||
    order.paymentStatus === 'partially_paid' ||
    (order.paymentConfirmations && order.paymentConfirmations.length > 0) ||
    order.receipt?.receiptNumber;

  if (!hasVerifiedPayment) {
    return res.status(400).json({
      success: false,
      message: 'Receipt is only available after a payment transaction has been verified.'
    });
  }

  const { cleanReceiptNo, transactionRef } = resolveReceiptIdentifiers(order);
  if (!order.receipt || order.receipt.receiptNumber !== cleanReceiptNo) {
    if (!order.transactionId && transactionRef) {
      order.transactionId = transactionRef;
    }
    order.receipt = {
      ...(order.receipt || {}),
      receiptNumber: cleanReceiptNo,
      issueDate: order.receipt?.issueDate || new Date(),
      paymentType: order.paymentStatus === 'partially_paid' ? 'partial' : (order.receipt?.paymentType || 'full'),
      amountReceived: order.totalPaid || order.receipt?.amountReceived || order.total,
      outstandingBalance: Math.max(0, (order.total || 0) - (order.totalPaid || order.total || 0)),
      generatedAt: order.receipt?.generatedAt || new Date()
    };
    try { await order.save(); } catch (_) { }
  }

  await generateReceiptPDF(order, res);
});

// @desc    Initiate dynamic/manual gateway refund
// @route   POST /api/admin/orders/:id/refund
// @access  Private/Admin
const refundOrder = asyncHandler(async (req, res) => {
  const { id } = req.params;
  const { reason, forceManual = false } = req.body;

  if (!reason) {
    res.status(400);
    throw new Error('Please provide a reason for initiating this refund');
  }

  const order = await Order.findById(id);
  if (!order) {
    res.status(404);
    throw new Error('Order not found');
  }

  if (!['paid', 'partially_paid'].includes(order.paymentStatus)) {
    res.status(400);
    throw new Error('Can only refund orders that have received a full or partial payment');
  }
  const refundAmount = Number(order.totalPaid) > 0 ? Number(order.totalPaid) : Number(order.total);

  // Find original successful transaction
  const tx = await PaymentTransaction.findOne({ order: order._id, status: 'SUCCESS' });
  let gatewayRefundSuccess = false;
  let refundDetails = {};

  if (tx && tx.provider === 'PAYPAL' && !forceManual) {
    // Process live automated PayPal refund via REST API!
    try {
      console.log(`💸 Initiating automated PayPal refund for Order ${order.orderNumber}...`);
      const captureId = tx.rawResponse?.purchase_units?.[0]?.payments?.captures?.[0]?.id || tx.transactionId;
      
      const { getPayPalAccessToken } = await import('../services/paypalService.js');
      const paypalAccessToken = await getPayPalAccessToken();
      const paypalUrl = process.env.PAYPAL_ENVIRONMENT === 'production' 
        ? 'https://api-m.paypal.com' 
        : 'https://api-m.sandbox.paypal.com';

      const response = await axios.post(
        `${paypalUrl}/v2/payments/captures/${captureId}/refund`,
        { note_to_payer: reason },
        {
          headers: {
            Authorization: `Bearer ${paypalAccessToken}`,
            'Content-Type': 'application/json'
          }
        }
      );

      if (response.data && ['COMPLETED', 'PENDING'].includes(response.data.status)) {
        gatewayRefundSuccess = true;
        refundDetails = response.data;
        console.log(`✅ PayPal gateway refund successful: ID=${response.data.id}`);
      }
    } catch (err) {
      console.warn(`⚠️ PayPal gateway refund failed: ${err.message}. Recording manual fallback.`);
    }
  }

  // 1. Update order payment status to refunded
  order.paymentStatus = 'refunded';
  order.orderStatus = 'cancelled';
  order.orderEvents.push({
    status: 'REFUND_PROCESSED',
    note: `Refund processed by admin: ${req.user.email}. Gateway Refunded: ${gatewayRefundSuccess ? 'Yes' : 'No (Manual override)'}. Reason: ${reason}`,
    user: req.user._id
  });
  await order.save();

  // 2. Log reversed transaction in ledger
  await PaymentTransaction.create({
    order: order._id,
    provider: tx ? tx.provider : 'MPESA',
    transactionId: `REFUND-${Date.now()}`,
    amount: refundAmount,
    currency: 'KES',
    status: 'FAILED',
    rawResponse: { refunded: true, reason, gatewayRefundSuccess, refundDetails },
    metadata: { reason, refundedBy: req.user.email, date: new Date() }
  });

  // 3. Roll back product stock dynamically to replenish inventory!
  for (const item of order.items) {
    await Product.findByIdAndUpdate(item.product, {
      $inc: { 'inventory.stock': item.quantity },
      $set: { inStock: true }
    });
  }

  // 3b. Email customer refund notice (email only)
  const refundEmailTo = order.contact?.email || order.shippingAddress?.email;
  if (refundEmailTo) {
    sendEmail({
      to: refundEmailTo,
      subject: `Refund Processed - Order #${order.orderNumber} - Rerendet Coffee`,
      html: getOrderRefundedEmail({
        name: order.contact?.name || order.shippingAddress?.firstName,
        orderNumber: order.orderNumber,
        refundAmount,
        reason
      })
    }).catch(err => console.error('Refund email failed:', err.message));
  }
  broadcastOrderUpdate(order);

  // 4. Log admin activity
  await logActivity(req, 'INITIATED_REFUND', `Refunded order #${order.orderNumber}. Reason: ${reason}. Gateway: ${gatewayRefundSuccess ? 'Automated' : 'Manual'}`, order._id);

  res.json({
    success: true,
    message: gatewayRefundSuccess 
      ? 'Payment refunded successfully through gateway and inventory replenished' 
      : 'Refund recorded manually and inventory replenished successfully',
    data: order
  });
});

// @desc    Generate financial reconciliation comparison report
// @route   GET /api/admin/reports/reconciliation
// @access  Private/Admin
const getReconciliationReport = asyncHandler(async (req, res) => {
  const { startDate, endDate } = req.query;

  const filter = {};
  if (startDate || endDate) {
    filter.createdAt = {};
    if (startDate) filter.createdAt.$gte = new Date(startDate);
    if (endDate) filter.createdAt.$lte = new Date(endDate);
  }

  try {
    // 1. Aggregated total revenue of database orders
    const dbSummary = await Order.aggregate([
      { $match: { ...filter, paymentStatus: 'paid' } },
      {
        $group: {
          _id: '$paymentMethod',
          totalAmount: { $sum: '$total' },
          count: { $sum: 1 }
        }
      }
    ]);

    // 2. Aggregated total of PaymentTransaction ledger items
    const ledgerSummary = await PaymentTransaction.aggregate([
      { $match: { ...filter, status: 'SUCCESS' } },
      {
        $group: {
          _id: '$provider',
          totalAmount: { $sum: '$amount' },
          count: { $sum: 1 }
        }
      }
    ]);

    // 3. Scan for discrepancies
    const unmatchedOrders = await Order.find({
      ...filter,
      paymentStatus: 'paid'
    }).select('orderNumber total paymentMethod transactionId shippingAddress.email');

    const discrepancies = [];

    for (const order of unmatchedOrders) {
      const match = await PaymentTransaction.findOne({
        $or: [
          { transactionId: order.transactionId },
          { order: order._id }
        ],
        status: 'SUCCESS'
      });
      if (!match) {
        discrepancies.push({
          type: 'MISSING_TRANSACTION_LEDGER',
          message: `Order #${order.orderNumber} is marked PAID, but no matching transaction was found in the secure ledger`,
          orderId: order._id,
          orderNumber: order.orderNumber,
          amount: order.total,
          method: order.paymentMethod
        });
      }
    }

    res.json({
      success: true,
      data: {
        dbSummary,
        ledgerSummary,
        discrepancies,
        reportTimeframe: { startDate, endDate }
      }
    });
  } catch (error) {
    res.status(500);
    throw new Error('Failed to generate reconciliation audit: ' + error.message);
  }
});

// @desc    Get system health, cache status, and background queues telemetry
// @route   GET /api/admin/system-health
// @access  Private/Admin
const getSystemHealth = asyncHandler(async (req, res) => {
  let cacheStats = {
    connected: isRedisConnected,
    client: !!redisClient,
    totalKeys: 0,
    catalogKeys: 0,
    settingsCached: false
  };

  let queueStats = {
    emailQueue: { active: 0, waiting: 0, completed: 0, failed: 0 },
    subscriptionQueue: { active: 0, waiting: 0, completed: 0, failed: 0 },
    retryQueue: { active: 0, waiting: 0, completed: 0, failed: 0 }
  };

  // 1. Gather Redis details if connected
  if (isRedisConnected && redisClient) {
    try {
      const keys = await redisClient.keys('*');
      cacheStats.totalKeys = keys.length;

      const catalogKeys = await redisClient.keys('products:catalog:*');
      cacheStats.catalogKeys = catalogKeys.length;

      const settingsExist = await redisClient.exists('app:settings');
      cacheStats.settingsCached = !!settingsExist;
    } catch (err) {
      console.error('Failed to query Redis cache stats:', err.message);
    }
  }

  // 2. Gather BullMQ queue statistics
  if (emailQueue && subscriptionQueue && retryQueue) {
    try {
      queueStats.emailQueue = await emailQueue.getJobCounts('active', 'waiting', 'completed', 'failed');
      queueStats.subscriptionQueue = await subscriptionQueue.getJobCounts('active', 'waiting', 'completed', 'failed');
      queueStats.retryQueue = await retryQueue.getJobCounts('active', 'waiting', 'completed', 'failed');
    } catch (err) {
      console.error('Failed to query BullMQ stats:', err.message);
    }
  }

  // 3. Fetch security webhook block audits or signature validations
  const recentSecurityAudits = await ActivityLog.find({
    action: { $in: ['LOGIN', 'SETTINGS_UPDATE', 'MPESA_WEBHOOK_BLOCKED', 'STRIPE_SIGNATURE_ERROR'] }
  })
    .sort({ createdAt: -1 })
    .limit(10);

  // 4. Summarize system resources
  const memoryUsage = process.memoryUsage();
  const uptime = process.uptime();

  // 5. Uptime aggregates from SystemHealthLog (last 24 hours)
  let uptimeStats = {
    totalChecks: 0,
    healthyChecks: 0,
    uptimePercent: 100,
    last24hAvgLatency: { mongodb: 0, redis: 0, queues: 0 },
    recentLogs: []
  };

  try {
    const twentyFourHoursAgo = new Date(Date.now() - 24 * 60 * 60 * 1000);

    const [totalChecks, healthyChecks, avgLatencyResult, recentLogs] = await Promise.all([
      SystemHealthLog.countDocuments({ timestamp: { $gte: twentyFourHoursAgo } }),
      SystemHealthLog.countDocuments({ timestamp: { $gte: twentyFourHoursAgo }, status: 'healthy' }),
      SystemHealthLog.aggregate([
        { $match: { timestamp: { $gte: twentyFourHoursAgo } } },
        {
          $group: {
            _id: null,
            avgMongoLatency: { $avg: '$services.mongodb.latencyMs' },
            avgRedisLatency: { $avg: '$services.redis.latencyMs' },
            avgQueuesLatency: { $avg: '$services.queues.latencyMs' }
          }
        }
      ]),
      SystemHealthLog.find()
        .sort({ timestamp: -1 })
        .limit(20)
        .lean()
    ]);

    const latencyAgg = avgLatencyResult[0] || {};

    uptimeStats = {
      totalChecks,
      healthyChecks,
      uptimePercent: totalChecks > 0 ? Math.round((healthyChecks / totalChecks) * 10000) / 100 : 100,
      last24hAvgLatency: {
        mongodb: Math.round(latencyAgg.avgMongoLatency || 0),
        redis: Math.round(latencyAgg.avgRedisLatency || 0),
        queues: Math.round(latencyAgg.avgQueuesLatency || 0)
      },
      recentLogs
    };
  } catch (err) {
    console.error('Failed to query SystemHealthLog aggregates:', err.message);
  }

  res.json({
    success: true,
    data: {
      cache: cacheStats,
      queues: queueStats,
      security: {
        recentAudits: recentSecurityAudits,
        stripeWebhookUrl: process.env.STRIPE_WEBHOOK_SECRET ? 'CONFIGURED' : 'MISSING',
        mpesaWebhookIpsWhitelisted: ['196.201.212.0/24', '196.201.213.0/24', '196.201.214.0/24']
      },
      resources: {
        uptimeSeconds: Math.floor(uptime),
        memoryRssMb: Math.round(memoryUsage.rss / (1024 * 1024)),
        memoryHeapUsedMb: Math.round(memoryUsage.heapUsed / (1024 * 1024)),
        nodeVersion: process.version
      },
      uptimeStats
    }
  });
});

// @desc    Manually clear/invalidate Redis caches (catalog or settings)
// @route   POST /api/admin/cache/invalidate
// @access  Private/Admin
const invalidateCache = asyncHandler(async (req, res) => {
  const { type } = req.body; // 'catalog' or 'settings' or 'all'

  if (!isRedisConnected || !redisClient) {
    res.status(400);
    throw new Error('Redis is not connected or initialized');
  }

  let clearedCount = 0;

  try {
    if (type === 'catalog' || type === 'all') {
      const keys = await redisClient.keys('products:catalog:*');
      if (keys.length > 0) {
        await redisClient.del(keys);
        clearedCount += keys.length;
      }
    }

    if (type === 'settings' || type === 'all') {
      const settingsExist = await redisClient.exists('app:settings');
      if (settingsExist) {
        await redisClient.del('app:settings');
        clearedCount += 1;
      }
    }

    // Log the cache clearance action
    await logActivity(req, 'SETTINGS_UPDATE', `Manually invalidated ${type} cache (${clearedCount} keys removed)`, req.user._id);

    res.json({
      success: true,
      message: `Successfully invalidated ${type} cache. Removed ${clearedCount} keys.`
    });
  } catch (err) {
    res.status(500);
    throw new Error(err.message || 'Failed to invalidate cache');
  }
});

// @desc    Perform itemized bulk action on products
// @route   POST /api/admin/products/bulk
// @access  Private/Admin
const bulkActionProducts = asyncHandler(async (req, res) => {
  const { productIds, action, value } = req.body;

  if (!Array.isArray(productIds) || productIds.length === 0) {
    res.status(400);
    throw new Error('Please provide an array of product IDs.');
  }

  if (!['publish', 'draft', 'setCategory', 'adjustStock', 'delete'].includes(action)) {
    res.status(400);
    throw new Error('Invalid bulk action specified.');
  }

  const results = [];
  let updatedCount = 0;
  let failedCount = 0;

  for (const id of productIds) {
    try {
      const product = await Product.findById(id);
      if (!product) {
        results.push({ id, success: false, reason: 'Product not found' });
        failedCount++;
        continue;
      }

      if (action === 'publish') {
        product.isActive = true;
        await product.save();
      } else if (action === 'draft') {
        product.isActive = false;
        await product.save();
      } else if (action === 'setCategory') {
        if (value && mongoose.Types.ObjectId.isValid(value)) {
          product.categoryId = value;
          await product.save();
        } else {
          results.push({ id, success: false, reason: 'Invalid Category ID' });
          failedCount++;
          continue;
        }
      } else if (action === 'adjustStock') {
        const delta = parseInt(value, 10);
        if (isNaN(delta)) {
          results.push({ id, success: false, reason: 'Invalid stock adjustment delta' });
          failedCount++;
          continue;
        }
        const currentStock = product.inventory?.stock ?? product.stock ?? 0;
        const newStock = currentStock + delta;
        if (newStock < 0) {
          results.push({ id, success: false, reason: `Stock cannot drop below 0 (current: ${currentStock}, adjustment: ${delta})` });
          failedCount++;
          continue;
        }
        if (product.inventory) {
          product.inventory.stock = newStock;
        } else {
          product.stock = newStock;
        }
        product.inStock = newStock > 0;
        await product.save();
      } else if (action === 'delete') {
        await product.deleteOne();
      }

      results.push({ id, name: product.name, success: true });
      updatedCount++;
    } catch (err) {
      results.push({ id, success: false, reason: err.message });
      failedCount++;
    }
  }

  await logActivity(req, 'BULK_PRODUCT_ACTION', `Executed bulk ${action} on ${productIds.length} products (Success: ${updatedCount}, Failed: ${failedCount})`);

  res.json({
    success: true,
    message: `Bulk action '${action}' completed`,
    data: {
      total: productIds.length,
      updatedCount,
      failedCount,
      results
    }
  });
});

export {
  getDashboardStats,
  getOrders,
  getOrderDetail,
  updateOrderStatus,
  getProducts,
  createProduct,
  updateProduct,
  deleteProduct,
  getUsers,
  getContacts,
  updateContactStatus,
  replyContact,
  deleteContact,
  toggleCustomerPasswordUnlock,
  getSettings,
  updateSettings,
  getSalesAnalytics,
  getActivityLogs,
  updateUserRole,
  toggleUserStatus,
  deleteUser,
  testEmailConfig,
  checkNewOrders,
  getAdminOverview,
  getAbandonedCartsReport,
  getPaymentsReport,
  getCustomersReport,
  getInventoryReport,
  getCouponsReport,
  exportOrdersCSV,
  exportCustomersCSV,
  updateProductStock,
  resetUserSecurity,
  generateUserPasswordReset,
  revokeUserPasswordRecovery,
  getUserRecoveryHistory,
  getUserSessions,
  revokeUserSession,
  getPaymentTransactions,
  manualPaymentOverride,
  confirmPayment,
  rejectPaymentReport,
  getPaybillLedger,
  downloadAdminOrderReceipt,
  refundOrder,
  getReconciliationReport,
  getSystemHealth,
  invalidateCache,
  bulkActionProducts
};
