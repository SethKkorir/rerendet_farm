// models/Order.js - REFACTORED FOR GRANULAR LIFECYCLE MANAGEMENT
import mongoose from 'mongoose';

const orderItemSchema = new mongoose.Schema({
  product: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Product',
    required: false
  },
  productId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Product',
    required: false
  },
  name: { type: String, required: true },
  price: { type: Number, required: false },
  unitPrice: { type: Number, required: false },
  quantity: { type: Number, required: false, min: 1 },
  qty: { type: Number, required: false, min: 1 },
  image: { type: String, default: '/default-product.jpg' },
  size: { type: String, default: 'Standard' },
  grind: { type: String },
  itemTotal: { type: Number, required: false }
});

const contactSchema = new mongoose.Schema({
  name: { type: String, trim: true },
  phone: { type: String, trim: true },
  email: { type: String, trim: true, lowercase: true }
}, { _id: false });

const shippingSchema = new mongoose.Schema({
  county: { type: String, trim: true },
  subCounty: { type: String, trim: true },
  town: { type: String, trim: true },
  address: { type: String, trim: true },
  country: { type: String, default: 'Kenya' }
}, { _id: false });

const shippingAddressSchema = new mongoose.Schema({
  firstName: { type: String, required: false },
  lastName: { type: String, required: false },
  name: { type: String, required: false },
  email: { type: String, required: false },
  phone: { type: String, required: false },
  country: { type: String, default: 'Kenya' },
  county: { type: String },
  subCounty: { type: String },
  town: { type: String },
  address: { type: String, required: false },
  city: { type: String }, // Keep for legacy
  postalCode: { type: String },
  landmark: { type: String }
});

const orderEventSchema = new mongoose.Schema({
  status: { type: String, required: true },
  timestamp: { type: Date, default: Date.now },
  note: { type: String },
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' } // User who triggered the event (null if system)
});

const orderSchema = new mongoose.Schema({
  orderNumber: {
    type: String,
    unique: true
  },
  user: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: false,
    default: null
  },
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: false,
    default: null,
    index: true
  },
  guestTokenHash: {
    type: String,
    default: null,
    index: true
  },
  accessTokenHash: {
    type: String,
    default: null,
    index: true
  },
  contact: contactSchema,
  shipping: shippingSchema,
  items: [orderItemSchema],
  shippingAddress: shippingAddressSchema,

  // Financials
  itemsTotal: { type: Number, default: 0 },
  discount: { type: Number, default: 0 },
  subtotal: { type: Number, required: true, default: 0 },
  shippingCost: { type: Number, required: true, default: 0 },
  tax: { type: Number, required: true, default: 0 },
  total: { type: Number, required: true },

  // Canonical guest-checkout status: pending_payment | paid | failed | cancelled | fulfilled
  status: {
    type: String,
    enum: ['pending_payment', 'paid', 'failed', 'cancelled', 'fulfilled', 'Confirmed', 'Processing', 'Shipped', 'Delivered', 'Cancelled', 'Returned'],
    default: 'pending_payment',
    index: true
  },

  // === GRANULAR STATUS FIELDS ===

  // Overall Lifecycle State
  orderStatus: {
    type: String,
    enum: ['open', 'completed', 'cancelled'],
    default: 'open',
    index: true
  },

  // Payment Lifecycle
  paymentStatus: {
    type: String,
    enum: ['pending', 'payment_reported', 'paid', 'partially_paid', 'expired', 'failed', 'refunded'],
    default: 'pending',
    index: true
  },

  // Customer Payment Reporting (unconfirmed until admin verifies)
  paymentReporting: {
    reported: { type: Boolean, default: false },
    reportedAt: { type: Date },
    mpesaCode: { type: String, trim: true, uppercase: true },
    customerPhone: { type: String, trim: true },
    notes: { type: String, trim: true },
    reportedCount: { type: Number, default: 0 },
    submittedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    rejectionCount: { type: Number, default: 0 },
    lastRejectedCode: { type: String, trim: true, uppercase: true, default: null },
    lastRejectionReason: { type: String, trim: true, default: null },
    rejectedAt: { type: Date, default: null },
    rejectedHistory: [
      {
        mpesaCode: { type: String, trim: true, uppercase: true },
        reason: { type: String, trim: true },
        rejectedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        rejectedAt: { type: Date, default: Date.now }
      }
    ]
  },

  // Manual Paybill Confirmation Details (latest/aggregate for backward compatibility)
  paymentConfirmation: {
    mpesaCode: {
      type: String,
      trim: true,
      uppercase: true
    },
    amountReceived: {
      type: Number
    },
    confirmedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User'
    },
    confirmedAt: {
      type: Date
    }
  },

  // Verified Payment Transactions History (Supports Multiple Partial Payments)
  paymentConfirmations: [
    {
      mpesaCode: {
        type: String,
        trim: true,
        uppercase: true,
        required: true
      },
      amountReceived: {
        type: Number,
        required: true
      },
      confirmedBy: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User'
      },
      confirmedAt: {
        type: Date,
        default: Date.now
      },
      receiptNumber: {
        type: String,
        trim: true
      },
      notes: {
        type: String,
        trim: true
      }
    }
  ],

  // Official Digital Payment Receipt
  receipt: {
    receiptNumber: { type: String, trim: true },
    issueDate: { type: Date },
    paymentType: { type: String, enum: ['full', 'partial'] },
    amountReceived: { type: Number },
    outstandingBalance: { type: Number, default: 0 },
    downloadUrl: { type: String },
    generatedAt: { type: Date }
  },

  // Payment Expiration for Paybill Orders
  paymentExpiresAt: {
    type: Date,
    index: true
  },

  // Extended Grace Expiry after Customer Reports Payment (allows admin review window)
  paymentGraceExpiresAt: {
    type: Date,
    index: true
  },

  // Stock Reservation Status (for idempotent release)
  stockReleased: {
    type: Boolean,
    default: false
  },

  // Stock Reservation Policy (Configurable SLA & Extensions)
  reservationStartedAt: {
    type: Date,
    default: Date.now
  },
  reservationExpiresAt: {
    type: Date,
    index: true
  },
  reservationExtended: {
    type: Boolean,
    default: false
  },
  reservationExtendedAt: {
    type: Date
  },
  slaBreachAlerted: {
    type: Boolean,
    default: false
  },
  capAlerted: {
    type: Boolean,
    default: false
  },

  // Unified Payment Ledger Aggregates
  totalPaid: {
    type: Number,
    default: 0,
    min: 0
  },
  outstandingBalance: {
    type: Number
  },

  // Fulfillment Lifecycle (Packing & Delivery)
  fulfillmentStatus: {
    type: String,
    enum: ['unfulfilled', 'received', 'roasting', 'packed', 'shipped', 'out_for_delivery', 'delivered', 'returned'],
    default: 'unfulfilled',
    index: true
  },

  // Cancellation reasons and fees
  cancellationReason: { type: String },
  cancellationNote: { type: String },
  cancellationFee: { type: Number, default: 0 },
  cancellationFeeApplied: { type: Boolean, default: false },

  // Delivery details
  deliveryFee: { type: Number, default: 0 },
  countyDeliveryRate: { type: Number },
  estimatedDeliveryDays: { type: Number },

  // Roast stages & substages
  roastStage: {
    type: String,
    enum: [null, 'pending', 'none', 'roast_scheduled', 'roasting_in_progress', 'resting_quality_check', 'packaged', 'handed_to_courier'],
    default: null,
    index: true
  },

  // Metadata
  paymentMethod: {
    type: String,
    enum: ['paybill', 'cod', 'mpesa', 'card'],
    default: 'paybill',
    required: true
  },
  idempotencyKey: { type: String, index: true },
  transactionId: { type: String },
  manualTransactionId: { type: String }, // For Paybill/Manual Verification
  paymentVerificationStatus: {
    type: String,
    enum: ['unverified', 'verified', 'rejected'],
    default: 'unverified'
  },
  trackingNumber: { type: String, index: true },
  customerDeliveredConfirmed: { type: Boolean, default: false },
  customerDeliveredConfirmedAt: { type: Date },
  estimatedDeliveryDate: { type: Date },
  notes: { type: String },

  // Audit Trail
  orderEvents: [orderEventSchema],
  trackingHistory: [
    {
      status: String,
      location: String,
      message: String,
      timestamp: { type: Date, default: Date.now }
    }
  ],

  // Subscription & Discounts
  isSubscription: { type: Boolean, default: false },
  subscriptionFrequency: { type: String, enum: ['weekly', 'bi-weekly', 'monthly'] },
  couponCode: { type: String, uppercase: true },
  discountAmount: { type: Number, default: 0 },

  // Deprecated legacy field — DO NOT set a Date default or add a TTL (expireAfterSeconds) index.
  // Orders must be retained permanently for history & audit; payment/stock expiry uses paymentExpiresAt & reservationExpiresAt.
  expiresAt: {
    type: Date,
    default: null
  }

}, {
  timestamps: true,
  toJSON: { virtuals: true },
  toObject: { virtuals: true }
});

// Synchronize new guest-checkout fields and legacy fields
orderSchema.pre('validate', function (next) {
  if (this.userId && !this.user) {
    this.user = this.userId;
  } else if (this.user && !this.userId) {
    this.userId = this.user;
  }

  if (this.itemsTotal && !this.subtotal) {
    this.subtotal = this.itemsTotal;
  } else if (this.subtotal && !this.itemsTotal) {
    this.itemsTotal = this.subtotal;
  }

  if (this.discount && !this.discountAmount) {
    this.discountAmount = this.discount;
  } else if (this.discountAmount && !this.discount) {
    this.discount = this.discountAmount;
  }

  if (typeof this.deliveryFee === 'number' && !this.shippingCost) {
    this.shippingCost = this.deliveryFee;
  } else if (typeof this.shippingCost === 'number' && !this.deliveryFee) {
    this.deliveryFee = this.shippingCost;
  }

  if (typeof this.total === 'number') {
    if (typeof this.totalPaid !== 'number') this.totalPaid = 0;
    this.outstandingBalance = Math.max(0, this.total - this.totalPaid);
  }

  if (Array.isArray(this.items)) {
    this.items.forEach((item) => {
      if (item.productId && !item.product) item.product = item.productId;
      if (item.product && !item.productId) item.productId = item.product;
      if (item.unitPrice !== undefined && item.price === undefined) item.price = item.unitPrice;
      if (item.price !== undefined && item.unitPrice === undefined) item.unitPrice = item.price;
      if (item.qty !== undefined && item.quantity === undefined) item.quantity = item.qty;
      if (item.quantity !== undefined && item.qty === undefined) item.qty = item.quantity;
      if (item.itemTotal === undefined) {
        item.itemTotal = (Number(item.unitPrice ?? item.price) || 0) * (Number(item.qty ?? item.quantity) || 1);
      }
    });
  }

  if (this.contact || this.shipping) {
    if (!this.shippingAddress) this.shippingAddress = {};
    if (this.contact?.name && !this.shippingAddress.name) {
      this.shippingAddress.name = this.contact.name;
    }
    if (this.contact?.phone && !this.shippingAddress.phone) {
      this.shippingAddress.phone = this.contact.phone;
    }
    if (this.contact?.email && !this.shippingAddress.email) {
      this.shippingAddress.email = this.contact.email;
    }
    if (this.shipping?.county && !this.shippingAddress.county) {
      this.shippingAddress.county = this.shipping.county;
    }
    if (this.shipping?.town && !this.shippingAddress.town) {
      this.shippingAddress.town = this.shipping.town;
    }
    if (this.shipping?.address && !this.shippingAddress.address) {
      this.shippingAddress.address = this.shipping.address;
    }
  }

  // Keep status synchronized with paymentStatus / fulfillmentStatus / orderStatus
  if (this.orderStatus === 'cancelled') {
    this.status = 'cancelled';
  } else if (this.fulfillmentStatus === 'delivered') {
    this.status = 'fulfilled';
  } else if (this.paymentStatus === 'paid') {
    this.status = 'paid';
  } else if (this.paymentStatus === 'failed' || this.paymentStatus === 'expired') {
    this.status = 'failed';
  } else if (!this.status) {
    this.status = 'pending_payment';
  }

  next();
});

// Generate Order Number & Tracking Number
orderSchema.pre('save', function (next) {
  if (this.isNew) {
    // 1. Generate Order Number (e.g. RF-2026-000123)
    if (!this.orderNumber) {
      const year = new Date().getFullYear();
      const random = Math.floor(100000 + Math.random() * 900000).toString();
      this.orderNumber = `RF-${year}-${random}`;
    }

    // 2. Generate Tracking Number (Simple 4-digit code e.g. 2345)
    if (!this.trackingNumber) {
      this.trackingNumber = Math.floor(1000 + Math.random() * 9000).toString();
    }

    // 3. Set paymentExpiresAt for Paybill orders (default: 24h)
    if (this.paymentMethod === 'paybill' && !this.paymentExpiresAt) {
      const hours = parseInt(process.env.PAYBILL_EXPIRY_HOURS, 10) || 24;
      this.paymentExpiresAt = new Date(Date.now() + hours * 60 * 60 * 1000);
    }
    if (/^mpesa(?:[-_ ]?stk|[-_ ]?express)?$/i.test(String(this.paymentMethod || '')) && !this.paymentExpiresAt) {
      const minutes = parseInt(process.env.MPESA_PAYMENT_EXPIRY_MINUTES, 10) || 30;
      this.paymentExpiresAt = new Date(Date.now() + minutes * 60 * 1000);
    }

    // Initial Log
    this.orderEvents.push({
      status: 'ORDER_CREATED',
      note: 'Order placed by customer'
    });
  }
  next();
});

// Statics: Validate Status Transitions
orderSchema.statics.validateTransition = function (type, currentVal, newVal) {
  if (!currentVal || !newVal || currentVal === newVal) return true;

  if (type === 'paymentStatus') {
    const allowed = {
      pending: ['payment_reported', 'paid', 'partially_paid', 'expired', 'failed'],
      payment_reported: ['paid', 'partially_paid', 'expired', 'pending', 'failed'],
      partially_paid: ['payment_reported', 'paid', 'failed', 'expired'],
      failed: ['paid', 'pending', 'payment_reported'],
      paid: ['refunded'],
      expired: ['paid', 'pending'],
      refunded: []
    };
    return (allowed[currentVal] || []).includes(newVal);
  }

  if (type === 'fulfillmentStatus') {
    const allowed = {
      unfulfilled: ['received', 'roasting', 'packed', 'cancelled', 'returned'],
      received: ['roasting', 'packed', 'cancelled', 'returned'],
      roasting: ['packed', 'shipped', 'out_for_delivery', 'cancelled', 'returned'],
      packed: ['shipped', 'out_for_delivery', 'delivered', 'cancelled', 'returned'],
      shipped: ['out_for_delivery', 'delivered', 'returned'],
      out_for_delivery: ['delivered', 'returned'],
      delivered: ['returned'],
      returned: []
    };
    return (allowed[currentVal] || []).includes(newVal);
  }

  if (type === 'orderStatus') {
    const allowed = {
      open: ['completed', 'cancelled'],
      completed: ['cancelled'],
      cancelled: []
    };
    return (allowed[currentVal] || []).includes(newVal);
  }

  return true;
};

// Add indexes for performance & uniqueness
orderSchema.index({ createdAt: -1 });
orderSchema.index({ paymentStatus: 1, createdAt: -1 });
orderSchema.index({ user: 1 });
orderSchema.index({ paymentMethod: 1, paymentStatus: 1, paymentExpiresAt: 1 });
orderSchema.index({ 'paymentConfirmation.mpesaCode': 1 }, { unique: true, sparse: true });
orderSchema.index({ 'paymentConfirmations.mpesaCode': 1 }, { unique: true, sparse: true });
orderSchema.index({ 'receipt.receiptNumber': 1 }, { unique: true, sparse: true });

const Order = mongoose.model('Order', orderSchema, 'orders');

export default Order;