import asyncHandler from 'express-async-handler';
import {
  addCartItem as addCartItemToRedis,
  clearCart as clearRedisCart,
  clearGuestCartCookie,
  encodeCartProductId,
  getCart as getRedisCart,
  mergeGuestCartIntoUser,
  moveSavedItemToCart as moveSavedItemToRedisCart,
  removeCartItem as removeRedisCartItem,
  removeSavedItem as removeRedisSavedItem,
  replaceCart,
  saveCartItemForLater as saveCartItemForLaterInRedis,
  updateCartItem as updateRedisCartItem
} from '../services/cartService.js';

const getIdentity = (req) => ({
  userId: req.user?._id,
  guestToken: req.guest?.token
});

const sendCartError = (res, error) => {
  const status = Number.isInteger(error.statusCode) ? error.statusCode : 500;
  if (status >= 500) {
    console.error('Cart request failed:', error.message);
  }
  return res.status(status).json({
    success: false,
    message: status >= 500
      ? 'Cart service is temporarily unavailable. Please try again.'
      : error.message
  });
};

const handleCartRequest = (handler) => asyncHandler(async (req, res) => {
  try {
    await handler(req, res);
  } catch (error) {
    sendCartError(res, error);
  }
});

const getCart = handleCartRequest(async (req, res) => {
  const cart = await getRedisCart(getIdentity(req));
  res.json({ success: true, data: cart });
});

const addToCart = handleCartRequest(async (req, res) => {
  const { productId, size, grind } = req.body || {};
  const qty = req.body?.qty ?? req.body?.quantity ?? 1;
  const variantProductId = encodeCartProductId(productId, size, grind);
  const cart = await addCartItemToRedis(getIdentity(req), variantProductId, qty);
  res.status(200).json({ success: true, message: 'Product added to cart.', data: cart });
});

const syncCart = handleCartRequest(async (req, res) => {
  const rawItems = req.body?.items ?? req.body?.cart;
  if (!Array.isArray(rawItems)) {
    return res.status(400).json({ success: false, message: 'Cart items must be an array.' });
  }

  const items = rawItems.map((item) => ({
    productId: item.productId
      ? encodeCartProductId(String(item.productId).split('|')[0], item.size, item.grind)
      : encodeCartProductId(item.product || item._id, item.size, item.grind),
    qty: item.qty ?? item.quantity
  }));
  const rawSaved = req.body?.savedForLater;
  const savedForLater = Array.isArray(rawSaved)
    ? rawSaved.map((item) => ({
        productId: item.productId
          ? encodeCartProductId(String(item.productId).split('|')[0], item.size, item.grind)
          : encodeCartProductId(item.product || item._id, item.size, item.grind),
        qty: item.qty ?? item.quantity ?? 1
      }))
    : undefined;
  const cart = await replaceCart(getIdentity(req), items, savedForLater);
  res.json({ success: true, message: 'Cart synchronized.', data: cart });
});

const updateCartItem = handleCartRequest(async (req, res) => {
  const qty = req.body?.qty ?? req.body?.quantity;
  const cart = await updateRedisCartItem(getIdentity(req), req.params.itemId, qty);
  res.json({ success: true, message: 'Cart item updated.', data: cart });
});

const removeFromCart = handleCartRequest(async (req, res) => {
  const cart = await removeRedisCartItem(getIdentity(req), req.params.itemId);
  res.json({ success: true, message: 'Item removed from cart.', data: cart });
});

const saveForLater = handleCartRequest(async (req, res) => {
  const { productId, size, grind } = req.body || {};
  const variantProductId = req.params.itemId || encodeCartProductId(String(productId || '').split('|')[0], size, grind);
  const cart = await saveCartItemForLaterInRedis(getIdentity(req), variantProductId);
  res.json({ success: true, message: 'Item saved for later.', data: cart });
});

const moveToCart = handleCartRequest(async (req, res) => {
  const { productId, size, grind } = req.body || {};
  const variantProductId = req.params.itemId || encodeCartProductId(String(productId || '').split('|')[0], size, grind);
  const cart = await moveSavedItemToRedisCart(getIdentity(req), variantProductId);
  res.json({ success: true, message: 'Item moved to cart.', data: cart });
});

const removeSavedForLater = handleCartRequest(async (req, res) => {
  const { productId, size, grind } = req.body || {};
  const variantProductId = req.params.itemId || encodeCartProductId(String(productId || '').split('|')[0], size, grind);
  const cart = await removeRedisSavedItem(getIdentity(req), variantProductId);
  res.json({ success: true, message: 'Saved item removed.', data: cart });
});

const clearCart = handleCartRequest(async (req, res) => {
  const cart = await clearRedisCart(getIdentity(req));
  res.json({ success: true, message: 'Cart cleared.', data: cart });
});

const getCartSummary = handleCartRequest(async (req, res) => {
  const cart = await getRedisCart(getIdentity(req));
  res.json({
    success: true,
    data: {
      itemsCount: cart.itemsCount,
      uniqueItemsCount: cart.items.length,
      subtotal: cart.subtotal,
      totalPrice: cart.subtotal,
      currency: cart.currency
    }
  });
});

const mergeCarts = handleCartRequest(async (req, res) => {
  if (!req.user?._id) {
    return res.status(401).json({ success: false, message: 'Sign in to merge carts.' });
  }
  const guestToken = req.cookies?.guest_token;
  if (guestToken) {
    await mergeGuestCartIntoUser(req.user._id, guestToken);
    clearGuestCartCookie(res);
  }
  const cart = await getRedisCart({ userId: req.user._id });
  res.json({ success: true, message: 'Cart merged.', data: cart });
});

export {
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
};
