import mongoose from 'mongoose';

export const FUNNEL_EVENT_NAMES = [
  'product_viewed',
  'cart_viewed',
  'checkout_started',
  'details_completed',
  'payment_requested',
  'payment_succeeded',
  'payment_failed',
  'payment_connection_lost',
  'payment_phone_busy',
  'payment_unconfirmed',
  'payment_claim_submitted'
];

const funnelEventSchema = new mongoose.Schema({
  sessionId: {
    type: String,
    required: true,
    trim: true,
    maxlength: 128,
    index: true
  },
  event: {
    type: String,
    required: true,
    enum: FUNNEL_EVENT_NAMES,
    index: true
  },
  productId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Product',
    required: false,
    default: undefined
  },
  at: {
    type: Date,
    default: Date.now,
    index: true
  }
}, {
  versionKey: false
});

funnelEventSchema.index({ at: 1, event: 1 });
funnelEventSchema.index({ sessionId: 1, event: 1, at: 1 });

const FunnelEvent = mongoose.models.FunnelEvent || mongoose.model('FunnelEvent', funnelEventSchema);

export default FunnelEvent;
