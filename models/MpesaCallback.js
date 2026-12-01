import mongoose from 'mongoose';

const mpesaCallbackSchema = new mongoose.Schema({
  callbackType: {
    type: String,
    enum: ['STK', 'C2B_CONFIRMATION', 'C2B_VALIDATION'],
    default: 'STK',
    index: true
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
  transId: {
    type: String,
    trim: true,
    uppercase: true,
    default: null
  },
  payload: {
    type: mongoose.Schema.Types.Mixed,
    required: true
  },
  conflictingPayloads: {
    type: [mongoose.Schema.Types.Mixed],
    default: []
  },
  status: {
    type: String,
    enum: ['RECEIVED', 'PROCESSING', 'PROCESSED', 'UNMATCHED', 'REVIEW'],
    default: 'RECEIVED',
    index: true
  },
  deliveryCount: {
    type: Number,
    default: 1
  },
  sourceIp: {
    type: String,
    default: null
  },
  lastReceivedAt: {
    type: Date,
    default: Date.now
  },
  lastAttemptAt: {
    type: Date,
    default: null
  },
  processedAt: {
    type: Date,
    default: null
  },
  lastError: {
    type: String,
    default: null
  }
}, {
  timestamps: true,
  versionKey: false
});

mpesaCallbackSchema.index(
  { checkoutRequestId: 1 },
  { unique: true, partialFilterExpression: { checkoutRequestId: { $type: 'string' } } }
);
mpesaCallbackSchema.index(
  { transId: 1 },
  { unique: true, partialFilterExpression: { transId: { $type: 'string' } } }
);
mpesaCallbackSchema.index({ status: 1, updatedAt: 1 });
mpesaCallbackSchema.index({ callbackType: 1, status: 1 });

const MpesaCallback = mongoose.model('MpesaCallback', mpesaCallbackSchema);

export default MpesaCallback;
