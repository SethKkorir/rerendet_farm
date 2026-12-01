import express from 'express';
import { optionalAuth, protect } from '../middleware/authMiddleware.js';
import { draftLimiter } from '../middleware/checkoutRateLimit.js';
import {
  createOrder,
  getUserOrders,
  validateCheckoutDetails,
  saveCheckoutDraft,
  getCheckoutDraft
} from '../controllers/checkoutController.js';

const router = express.Router();

router.put('/details', optionalAuth, draftLimiter, validateCheckoutDetails);
router.put('/draft', optionalAuth, draftLimiter, saveCheckoutDraft);
router.get('/draft', optionalAuth, getCheckoutDraft);

router.route('/')
  .post(protect, createOrder)
  .get(protect, getUserOrders);

export default router;
