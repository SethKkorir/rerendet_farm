// routes/cartRoutes.js
import express from 'express';
import {
  getCart,
  addToCart,
  syncCart,
  updateCartItem,
  removeFromCart,
  saveForLater,
  moveToCart,
  removeSavedForLater,
  clearCart,
  getCartSummary,
  mergeCarts
} from '../controllers/cartController.js';
import { optionalAuth } from '../middleware/authMiddleware.js';

const router = express.Router();

router.use(optionalAuth);

router.route('/')
  .get(getCart)
  .delete(clearCart);

router.route('/summary')
  .get(getCartSummary);

router.route('/items')
  .post(addToCart);

router.route('/sync')
  .post(syncCart);

router.route('/merge')
  .post(mergeCarts);

router.route('/save-for-later')
  .post(saveForLater);

router.route('/move-to-cart')
  .post(moveToCart);

router.route('/saved/remove')
  .post(removeSavedForLater);

router.route('/items/:itemId')
  .put(updateCartItem)
  .delete(removeFromCart);

export default router;
