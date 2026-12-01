import mongoose from 'mongoose';

const paymentTransactionSchema = new mongoose.Schema({
    order: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Order',
        required: false
    },
    orderId: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'Order',
        required: false,
        index: true
    },
    user: {
        type: mongoose.Schema.Types.ObjectId,
        ref: 'User',
        required: false
    },
    provider: {
        type: String,
        enum: ['MPESA', 'STRIPE', 'PAYPAL'],
        required: true
    },
    transactionId: {
        type: String, // MPESA Receipt Number or Stripe PaymentIntent ID
        required: true
        // Note: uniqueness enforced by compound index below (with provider), not here
    },
    /**
     * idempotencyKey — Stores the original CheckoutRequestID even after
     * transactionId is updated to the official MPESA receipt number.
     * This allows idempotency checks to always match on the original
     * Safaricom request identifier regardless of receipt substitution.
     */
    idempotencyKey: {
        type: String,
        index: true,
        default: null
    },
    requestIdempotencyKey: {
        type: String,
        trim: true,
        default: null
    },
    checkoutRequestId: {
        type: String,
        trim: true,
        default: null
    },
    merchantRequestId: {
        type: String,
        trim: true,
        default: null
    },
    phoneNumber: {
        type: String,
        trim: true,
        default: null
    },
    phone: {
        type: String,
        trim: true,
        default: null
    },
    expectedAmount: {
        type: Number,
        min: 0,
        default: null
    },
    mpesaReceiptNumber: {
        type: String,
        trim: true,
        uppercase: true,
        default: null
    },
    mpesaReceipt: {
        type: String,
        trim: true,
        uppercase: true,
        default: null
    },
    rawCallback: {
        type: Object,
        default: null
    },
    resultCode: {
        type: Number,
        default: null
    },
    resultDesc: {
        type: String,
        default: null
    },
    attemptNumber: {
        type: Number,
        min: 1,
        default: 1
    },
    isActive: {
        type: Boolean,
        default: false
    },
    reconciliationState: {
        type: String,
        enum: [
            'NONE',
            'REVIEW',
            'EXCESS_PAYMENT',
            'DUPLICATE_PAYMENT',
            'PAID_AFTER_CANCEL',
            'AMOUNT_MISMATCH',
            'IDENTITY_MISMATCH',
            'ORDER_EXPIRED_PAYMENT',
            'INITIATION_UNCERTAIN'
        ],
        default: 'NONE'
    },
    reconciliationNote: {
        type: String,
        default: null
    },
    queryBackoffStep: {
        type: Number,
        default: 0
    },
    countsTowardLimits: {
        type: Boolean,
        default: true
    },
    manualClaim: {
        submitted: { type: Boolean, default: false },
        mpesaCode: { type: String, trim: true, uppercase: true, default: null },
        orderNumber: { type: String, trim: true, default: null },
        submittedAt: { type: Date, default: null },
        notes: { type: String, trim: true, default: null }
    },
    amount: {
        type: Number,
        required: true
    },
    currency: {
        type: String,
        default: 'KES'
    },
    status: {
        type: String,
        enum: [
            'SUCCESS',
            'FAILED',
            'PENDING',
            'CANCELLED',
            'PROCESSING',
            'INITIATING',
            'UNKNOWN',
            'RECONCILIATION_REQUIRED'
        ],
        required: true
    },
    rawResponse: {
        type: Object // Store the full JSON from the provider for debugging
    },
    metadata: {
        type: Object // Flexible field for any extra provider-specific info
    },
    lastQueriedAt: {
        type: Date
    },
    /**
     * processedAt — Timestamp of when the transaction reached a terminal state
     * (SUCCESS or FAILED). Used for reconciliation age calculations.
     */
    processedAt: {
        type: Date,
        default: null
    }
}, {
    timestamps: true
});

/**
 * Compound unique index: (transactionId + provider)
 *
 * Why compound instead of single-field unique on transactionId:
 * Different providers can theoretically generate the same string ID
 * (e.g. Stripe and MPESA both using timestamp-based IDs). The compound
 * index is tighter and semantically correct — uniqueness is scoped to
 * a provider's own transaction namespace.
 */
paymentTransactionSchema.index({ transactionId: 1, provider: 1 }, { unique: true });

// Index for fast order-based lookups
paymentTransactionSchema.index({ order: 1, provider: 1 });
paymentTransactionSchema.index(
    { provider: 1, checkoutRequestId: 1 },
    { unique: true, partialFilterExpression: { checkoutRequestId: { $type: 'string' } } }
);
paymentTransactionSchema.index(
    { provider: 1, requestIdempotencyKey: 1 },
    { unique: true, partialFilterExpression: { requestIdempotencyKey: { $type: 'string' } } }
);
paymentTransactionSchema.index({ provider: 1, order: 1, status: 1, createdAt: -1 });
paymentTransactionSchema.index(
    { provider: 1, order: 1 },
    { unique: true, partialFilterExpression: { isActive: true } }
);

paymentTransactionSchema.pre('validate', function (next) {
    if (this.orderId && !this.order) this.order = this.orderId;
    if (this.order && !this.orderId) this.orderId = this.order;
    if (this.phone && !this.phoneNumber) this.phoneNumber = this.phone;
    if (this.phoneNumber && !this.phone) this.phone = this.phoneNumber;
    if (this.mpesaReceipt && !this.mpesaReceiptNumber) this.mpesaReceiptNumber = this.mpesaReceipt;
    if (this.mpesaReceiptNumber && !this.mpesaReceipt) this.mpesaReceipt = this.mpesaReceiptNumber;
    if (this.rawCallback && !this.rawResponse) this.rawResponse = this.rawCallback;
    next();
});

const PaymentTransaction = mongoose.model('PaymentTransaction', paymentTransactionSchema);

export default PaymentTransaction;

