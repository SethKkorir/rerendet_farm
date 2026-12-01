import mongoose from 'mongoose';
import { normalizeMpesaTransactionCode, isValidMpesaTransactionCode } from '../utils/mpesaUtils.js';

const verifiedPaymentSchema = new mongoose.Schema(
  {
    orderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Order',
      required: true,
      index: true
    },
    orderNumber: {
      type: String,
      required: true,
      trim: true,
      index: true
    },
    source: {
      type: String,
      enum: ['stk', 'c2b', 'manual'],
      required: true,
      index: true
    },
    transactionId: {
      type: String,
      required: true,
      trim: true,
      uppercase: true
    },
    amount: {
      type: Number,
      required: true,
      min: [0.01, 'Payment amount must be greater than zero']
    },
    currency: {
      type: String,
      default: 'KES',
      uppercase: true
    },
    verifiedBy: {
      type: mongoose.Schema.Types.Mixed, // 'safaricom_callback' or ObjectId string of admin
      required: true
    },
    verifiedAt: {
      type: Date,
      default: Date.now,
      index: true
    },
    stkAttemptId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'PaymentTransaction',
      default: null
    },
    c2bCallbackId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'MpesaCallback',
      default: null
    },
    customerReportId: {
      type: mongoose.Schema.Types.Mixed,
      default: null
    },
    status: {
      type: String,
      enum: ['VERIFIED', 'REVERSED', 'REFUNDED'],
      default: 'VERIFIED',
      index: true
    },
    reconciliationState: {
      type: String,
      enum: ['SETTLED', 'OVERPAYMENT_REVIEW', 'DUPLICATE_ATTEMPT'],
      default: 'SETTLED',
      index: true
    },
    notes: {
      type: String,
      trim: true,
      default: null
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {}
    }
  },
  {
    timestamps: true
  }
);

/**
 * Single unique database index across all payment sources using the normalized transactionId.
 * This guarantees that the same M-Pesa transaction code can never be credited through
 * STK, C2B, and manual verification simultaneously.
 */
verifiedPaymentSchema.index({ transactionId: 1 }, { unique: true });
verifiedPaymentSchema.index({ orderId: 1, verifiedAt: -1 });
verifiedPaymentSchema.index({ source: 1, verifiedAt: -1 });

verifiedPaymentSchema.pre('validate', function (next) {
  if (this.transactionId) {
    this.transactionId = normalizeMpesaTransactionCode(this.transactionId);
  }
  next();
});

const VerifiedPayment = mongoose.model('VerifiedPayment', verifiedPaymentSchema);

export default VerifiedPayment;
