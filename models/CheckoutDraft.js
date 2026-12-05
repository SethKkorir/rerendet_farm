import mongoose from 'mongoose';

export const DRAFT_TTL_SECONDS = 30 * 24 * 60 * 60;

const checkoutDraftSchema = new mongoose.Schema({
  guestTokenHash: {
    type: String,
    required: true,
    unique: true,
    index: true
  },
  phone: {
    type: String,
    required: true,
    trim: true,
    index: true
  },
  name: {
    type: String,
    trim: true,
    default: ''
  },
  county: {
    type: String,
    trim: true,
    default: ''
  },
  subCounty: {
    type: String,
    trim: true,
    default: ''
  },
  town: {
    type: String,
    trim: true,
    default: ''
  },
  address: {
    type: String,
    trim: true,
    default: ''
  },
  contactConsent: {
    type: Boolean,
    default: false
  },
  updatedAt: {
    type: Date,
    default: Date.now
  }
}, {
  versionKey: false
});

checkoutDraftSchema.index({ updatedAt: 1 }, { expireAfterSeconds: DRAFT_TTL_SECONDS });

const CheckoutDraft = mongoose.models.CheckoutDraft || mongoose.model('CheckoutDraft', checkoutDraftSchema);

export default CheckoutDraft;
