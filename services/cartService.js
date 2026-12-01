import { createHash, randomBytes } from 'node:crypto';
import Cart from '../models/Cart.js';
import Product from '../models/Product.js';
import User from '../models/User.js';
import { redisClient } from '../config/redis.js';

export const GUEST_CART_COOKIE = 'guest_token';
export const CART_TTL_SECONDS = 30 * 24 * 60 * 60;

const PRODUCT_ID_PATTERN = /^[a-f\d]{24}$/i;
const GUEST_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const VARIANT_SEPARATOR = '|';

export const hashToken = (token) => {
  if (!token || typeof token !== 'string') return null;
  return createHash('sha256').update(token).digest('hex');
};

const memoryCartStore = new Map();

const fallbackMemoryStore = {
  async get(key) {
    const entry = memoryCartStore.get(key);
    if (!entry) return null;
    if (entry.expiresAt && entry.expiresAt <= Date.now()) {
      memoryCartStore.delete(key);
      return null;
    }
    return entry.value;
  },
  async set(key, value, mode, ttlSeconds) {
    const expiresAt = mode === 'EX' && ttlSeconds ? Date.now() + ttlSeconds * 1000 : null;
    memoryCartStore.set(key, { value, expiresAt });
    return 'OK';
  },
  async expire(key, ttlSeconds) {
    const entry = memoryCartStore.get(key);
    if (!entry) return 0;
    entry.expiresAt = Date.now() + ttlSeconds * 1000;
    return 1;
  },
  async mget(...keys) {
    return Promise.all(keys.map((key) => this.get(key)));
  },
  async del(key) {
    return memoryCartStore.delete(key) ? 1 : 0;
  },
  multi() {
    const ops = [];
    return {
      set: (key, value, mode, ttlSeconds) => {
        ops.push(() => fallbackMemoryStore.set(key, value, mode, ttlSeconds));
      },
      del: (key) => {
        ops.push(() => fallbackMemoryStore.del(key));
      },
      exec: async () => Promise.all(ops.map((op) => op()))
    };
  }
};

const requireRedis = () => {
  if (redisClient && redisClient.status === 'ready') {
    return redisClient;
  }
  return fallbackMemoryStore;
};

export const encodeCartProductId = (productId, size = '', grind = '') => {
  const id = String(productId || '');
  if (!PRODUCT_ID_PATTERN.test(id)) {
    throw Object.assign(new Error('Product ID is invalid.'), { statusCode: 400 });
  }
  if (String(size).length > 100 || String(grind).length > 100) {
    throw Object.assign(new Error('Cart product variant is invalid.'), { statusCode: 400 });
  }

  if (!size && !grind) return id;
  return `${id}${VARIANT_SEPARATOR}${encodeURIComponent(size)}${VARIANT_SEPARATOR}${encodeURIComponent(grind)}`;
};

export const decodeCartProductId = (value) => {
  const [productId, encodedSize, encodedGrind, ...extra] = String(value || '').split(VARIANT_SEPARATOR);
  if (!PRODUCT_ID_PATTERN.test(productId) || extra.length > 0) {
    throw Object.assign(new Error('Cart product ID is invalid.'), { statusCode: 400 });
  }

  try {
    return {
      productId,
      size: encodedSize ? decodeURIComponent(encodedSize) : '',
      grind: encodedGrind ? decodeURIComponent(encodedGrind) : ''
    };
  } catch {
    throw Object.assign(new Error('Cart product variant is invalid.'), { statusCode: 400 });
  }
};

export const ensureGuestCartToken = (req, res) => {
  const currentToken = req.cookies?.[GUEST_CART_COOKIE];
  if (typeof currentToken === 'string' && /^[A-Za-z0-9_-]{43}$/.test(currentToken)) {
    return currentToken;
  }

  const token = randomBytes(32).toString('base64url');
  res.cookie(GUEST_CART_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: CART_TTL_SECONDS * 1000
  });
  if (req.cookies) req.cookies[GUEST_CART_COOKIE] = token;
  return token;
};

export const clearGuestCartCookie = (res) => {
  res.clearCookie(GUEST_CART_COOKIE, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/'
  });
  res.clearCookie(GUEST_CART_COOKIE, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/api'
  });
};

export const getCartKey = ({ userId, guestToken }) => {
  if (userId) return `cart:user:${userId}`;
  if (typeof guestToken === 'string' && GUEST_TOKEN_PATTERN.test(guestToken)) return `cart:${guestToken}`;
  throw Object.assign(new Error('A cart session is required.'), { statusCode: 401 });
};

const validateRawList = (items = []) => {
  if (!Array.isArray(items)) throw new Error('Stored cart data is invalid.');
  return items.map((item) => {
    if (
      !item ||
      typeof item.productId !== 'string' ||
      !Number.isInteger(item.qty) ||
      item.qty < 1
    ) {
      throw new Error('Stored cart data is invalid.');
    }
    return { productId: item.productId, qty: item.qty };
  });
};

const parseCartData = (serialized) => {
  if (!serialized) return { items: [], savedForLater: [] };
  let parsed;
  try {
    parsed = JSON.parse(serialized);
  } catch {
    throw new Error('Stored cart data is invalid.');
  }
  if (Array.isArray(parsed)) {
    return { items: validateRawList(parsed), savedForLater: [] };
  }
  if (parsed && typeof parsed === 'object') {
    return {
      items: validateRawList(parsed.items || []),
      savedForLater: validateRawList(parsed.savedForLater || [])
    };
  }
  throw new Error('Stored cart data is invalid.');
};

const parseCartItems = (serialized) => parseCartData(serialized).items;

const readCartData = async (key) => parseCartData(await requireRedis().get(key));

const readCartItems = async (key) => (await readCartData(key)).items;

const writeCartData = async (key, { items = [], savedForLater = [] } = {}) => {
  const payload = savedForLater.length > 0 ? { items, savedForLater } : items;
  await requireRedis().set(key, JSON.stringify(payload), 'EX', CART_TTL_SECONDS);
};

const writeCartItems = async (key, items) => {
  const existing = await readCartData(key);
  await writeCartData(key, { items, savedForLater: existing.savedForLater });
};

const getAvailableStock = (product) => {
  if (!product) return 0;
  const phys = Number(
    product.inventory?.physicalStock ??
    product.inventory?.stock ??
    product.stock ??
    product.quantity ??
    0
  );
  const res = Number(product.inventory?.reservedStock ?? 0);
  return Math.max(0, phys - res);
};

const isGrindMatching = (option, requested) => {
  if (!requested || !option) return true;
  const o = String(option).trim().toLowerCase();
  const r = String(requested).trim().toLowerCase();
  if (o === r) return true;
  const isOBeans = o.includes('bean') || o.includes('whole');
  const isRBeans = r.includes('bean') || r.includes('whole');
  if (isOBeans && isRBeans) return true;
  const isOGround = o.includes('ground') || o.includes('grind');
  const isRGround = r.includes('ground') || r.includes('grind');
  if (isOGround && isRGround) return true;
  return false;
};

const isSizeMatching = (optionSize, requestedSize) => {
  if (!requestedSize || !optionSize) return true;
  return String(optionSize).trim().toLowerCase() === String(requestedSize).trim().toLowerCase();
};

const loadProducts = async (items) => {
  const productIds = [...new Set(items.map((item) => decodeCartProductId(item.productId).productId))];
  if (!productIds.length) return new Map();
  const products = await Product.find({ _id: { $in: productIds } })
    .select('name images price sizes inventory isActive slug category roastLevel origin flavorNotes badge grindOptions inStock stock')
    .lean();
  return new Map(products.map((product) => [String(product._id), product]));
};

const validateVariant = (product, variant) => {
  if (!product) {
    throw Object.assign(new Error('Product is no longer available.'), { statusCode: 409 });
  }
  if (product.isActive === false) {
    throw Object.assign(new Error(`"${product.name}" is no longer available.`), { statusCode: 409 });
  }
  if (variant.size && product.sizes?.length && !product.sizes.some((option) => isSizeMatching(option.size, variant.size))) {
    throw Object.assign(new Error(`The selected size for ${product.name} is no longer available.`), { statusCode: 409 });
  }
  if (variant.grind && product.grindOptions?.length && !product.grindOptions.some((g) => isGrindMatching(g, variant.grind))) {
    throw Object.assign(new Error(`The selected grind for ${product.name} is no longer available.`), { statusCode: 409 });
  }
};

const isVariantAvailable = (product, variant) => (
  Boolean(product && product.isActive !== false) &&
  (!variant.size || !product.sizes?.length || product.sizes.some((option) => isSizeMatching(option.size, variant.size))) &&
  (!variant.grind || !product.grindOptions?.length || product.grindOptions.some((g) => isGrindMatching(g, variant.grind)))
);

const getVariantPrice = (product, variant) => {
  if (product.sizes?.length) {
    const option = product.sizes.find((size) => isSizeMatching(size.size, variant.size)) || product.sizes[0];
    return Number(option.price) || 0;
  }
  return Number(product.price) || 0;
};

const readLegacyUserCart = async (userId) => {
  const user = await User.findById(userId).select('cart').populate('cart.product', '_id').lean();
  const userItems = (user?.cart || []).flatMap((item) => {
    const productId = item.product?._id || item.product;
    if (!productId) return [];
    return [{
      productId: encodeCartProductId(productId, item.size || '', item.grind || ''),
      qty: Number(item.quantity) || 1
    }];
  });
  if (userItems.length) return userItems;

  const legacyCart = await Cart.findOne({ user: userId }).lean();
  return (legacyCart?.items || []).flatMap((item) => {
    const productId = item.product?._id || item.product;
    if (!productId) return [];
    return [{
      productId: encodeCartProductId(productId, item.size || item.variant || '', item.grind || ''),
      qty: Number(item.quantity) || 1
    }];
  });
};

const initializeUserCart = async (userId, key, serialized) => {
  if (serialized !== null) return parseCartItems(serialized);
  const legacyItems = await readLegacyUserCart(userId);
  if (!legacyItems.length) {
    await writeCartItems(key, []);
    return [];
  }
  const products = await loadProducts(legacyItems);
  const normalized = mergeCartItems([], legacyItems, products);
  await writeCartItems(key, normalized);
  return normalized;
};

export const normalizeCartItems = (items, products) => {
  const normalized = [];
  const quantitiesByProduct = new Map();
  const itemsByVariant = new Map();

  for (const item of items) {
    const variant = decodeCartProductId(item.productId);
    const product = products.get(variant.productId);
    if (!product || product.isActive === false) {
      throw Object.assign(new Error('A product in your cart is no longer available.'), { statusCode: 409 });
    }
    validateVariant(product, variant);

    const remaining = Math.max(
      0,
      getAvailableStock(product) - (quantitiesByProduct.get(variant.productId) || 0)
    );
    const variantKey = item.productId;
    const existing = itemsByVariant.get(variantKey);
    const desiredQty = Math.min((existing?.qty || 0) + item.qty, 1000);
    const allowedQty = Math.min(desiredQty, remaining + (existing?.qty || 0));
    if (allowedQty < 1) continue;

    quantitiesByProduct.set(
      variant.productId,
      (quantitiesByProduct.get(variant.productId) || 0) + (allowedQty - (existing?.qty || 0))
    );
    if (existing) {
      existing.qty = allowedQty;
    } else {
      const normalizedItem = { productId: variantKey, qty: allowedQty };
      normalized.push(normalizedItem);
      itemsByVariant.set(variantKey, normalizedItem);
    }
  }

  return normalized;
};

export const mergeCartItems = (userItems, guestItems, products) => {
  const availableItems = [...userItems, ...guestItems].filter((item) => {
    const variant = decodeCartProductId(item.productId);
    return isVariantAvailable(products.get(variant.productId), variant);
  });
  return normalizeCartItems(availableItems, products);
};

const hydrateItemList = (items, products) => items.flatMap((item) => {
  const variant = decodeCartProductId(item.productId);
  const product = products.get(variant.productId);
  if (!product || product.isActive === false) return [];

  validateVariant(product, variant);
  const price = getVariantPrice(product, variant);
  return [{
    productId: item.productId,
    product: {
      _id: product._id,
      name: product.name,
      images: product.images,
      slug: product.slug,
      category: product.category,
      roastLevel: product.roastLevel,
      origin: product.origin,
      flavorNotes: product.flavorNotes,
      badge: product.badge
    },
    name: product.name,
    price,
    quantity: item.qty,
    qty: item.qty,
    size: variant.size || product.sizes?.[0]?.size || 'Standard',
    grind: variant.grind || undefined,
    availableStock: getAvailableStock(product),
    inStock: getAvailableStock(product) > 0,
    itemTotal: price * item.qty
  }];
});

const hydrateCart = async (items, savedItems = []) => {
  const products = await loadProducts([...items, ...savedItems]);
  const hydratedItems = hydrateItemList(items, products);
  const hydratedSaved = hydrateItemList(savedItems, products);

  const subtotal = hydratedItems.reduce((sum, item) => sum + item.itemTotal, 0);
  return {
    items: hydratedItems,
    savedForLater: hydratedSaved,
    itemsCount: hydratedItems.reduce((sum, item) => sum + item.quantity, 0),
    subtotal,
    currency: 'KES'
  };
};

export const getCart = async (identity) => {
  const key = getCartKey(identity);
  const client = requireRedis();
  const serialized = await client.get(key);
  if (serialized !== null) await client.expire(key, CART_TTL_SECONDS);
  const parsed = parseCartData(serialized);
  const items = identity.userId
    ? await initializeUserCart(identity.userId, key, serialized)
    : parsed.items;
  const savedForLater = parsed.savedForLater || [];
  const products = await loadProducts([...items, ...savedForLater]);
  const availableItems = items.filter((item) => {
    const variant = decodeCartProductId(item.productId);
    return isVariantAvailable(products.get(variant.productId), variant);
  });
  const availableSaved = savedForLater.filter((item) => {
    const variant = decodeCartProductId(item.productId);
    return isVariantAvailable(products.get(variant.productId), variant);
  });
  const normalizedItems = normalizeCartItems(availableItems, products);
  const normalizedSaved = normalizeCartItems(availableSaved, products);
  if (
    JSON.stringify(normalizedItems) !== JSON.stringify(items) ||
    JSON.stringify(normalizedSaved) !== JSON.stringify(savedForLater)
  ) {
    await writeCartData(key, { items: normalizedItems, savedForLater: normalizedSaved });
  }
  return hydrateCart(normalizedItems, normalizedSaved);
};

export const replaceCart = async (identity, items, savedForLaterInput = undefined) => {
  if (!Array.isArray(items)) {
    throw Object.assign(new Error('Cart items must be an array.'), { statusCode: 400 });
  }
  const key = getCartKey(identity);
  const existing = await readCartData(key);
  const requestedItems = items.map((item) => {
    if (!item || !Number.isInteger(item.qty) || item.qty < 1 || item.qty > 1000) {
      throw Object.assign(new Error('Cart quantities must be positive whole numbers.'), { statusCode: 400 });
    }
    return { productId: String(item.productId || ''), qty: item.qty };
  });
  const rawSaved = Array.isArray(savedForLaterInput) ? savedForLaterInput : existing.savedForLater;
  const requestedSaved = rawSaved.map((item) => ({
    productId: String(item.productId || ''),
    qty: Math.max(1, Math.min(1000, parseInt(item.qty, 10) || 1))
  }));
  const products = await loadProducts([...requestedItems, ...requestedSaved]);
  const availableItems = requestedItems.filter((item) => {
    const variant = decodeCartProductId(item.productId);
    return isVariantAvailable(products.get(variant.productId), variant);
  });
  const availableSaved = requestedSaved.filter((item) => {
    const variant = decodeCartProductId(item.productId);
    return isVariantAvailable(products.get(variant.productId), variant);
  });
  const normalized = normalizeCartItems(availableItems, products);
  const normalizedSaved = normalizeCartItems(availableSaved, products);
  await writeCartData(key, { items: normalized, savedForLater: normalizedSaved });
  return hydrateCart(normalized, normalizedSaved);
};

export const addCartItem = async (identity, productId, qty) => {
  if (!Number.isInteger(qty) || qty < 1 || qty > 1000) {
    throw Object.assign(new Error('Quantity must be a positive whole number.'), { statusCode: 400 });
  }
  const key = getCartKey(identity);
  const items = await readCartItems(key);
  items.push({ productId: String(productId || ''), qty });
  return replaceCart(identity, items);
};

export const updateCartItem = async (identity, productId, qty) => {
  if (!Number.isInteger(qty) || qty < 1 || qty > 1000) {
    throw Object.assign(new Error('Quantity must be a positive whole number.'), { statusCode: 400 });
  }
  const key = getCartKey(identity);
  const items = await readCartItems(key);
  const found = items.some((item) => item.productId === productId);
  if (!found) {
    throw Object.assign(new Error('Cart item not found.'), { statusCode: 404 });
  }
  const updatedItems = items.map((item) => (
    item.productId === productId ? { ...item, qty } : item
  ));
  return replaceCart(identity, updatedItems);
};

export const removeCartItem = async (identity, productId) => {
  const key = getCartKey(identity);
  const data = await readCartData(key);
  const updatedItems = data.items.filter((item) => item.productId !== productId);
  if (data.items.length === updatedItems.length) {
    throw Object.assign(new Error('Cart item not found.'), { statusCode: 404 });
  }
  await writeCartData(key, { items: updatedItems, savedForLater: data.savedForLater });
  return hydrateCart(updatedItems, data.savedForLater);
};

export const saveCartItemForLater = async (identity, productId) => {
  const key = getCartKey(identity);
  const data = await readCartData(key);
  const target = data.items.find((item) => item.productId === productId);
  if (!target) {
    throw Object.assign(new Error('Cart item not found.'), { statusCode: 404 });
  }
  const remainingItems = data.items.filter((item) => item.productId !== productId);
  const nextSaved = [...data.savedForLater, target];
  return replaceCart(identity, remainingItems, nextSaved);
};

export const moveSavedItemToCart = async (identity, productId) => {
  const key = getCartKey(identity);
  const data = await readCartData(key);
  const target = data.savedForLater.find((item) => item.productId === productId);
  if (!target) {
    throw Object.assign(new Error('Saved item not found.'), { statusCode: 404 });
  }
  const remainingSaved = data.savedForLater.filter((item) => item.productId !== productId);
  const nextItems = [...data.items, target];
  return replaceCart(identity, nextItems, remainingSaved);
};

export const removeSavedItem = async (identity, productId) => {
  const key = getCartKey(identity);
  const data = await readCartData(key);
  const remainingSaved = data.savedForLater.filter((item) => item.productId !== productId);
  await writeCartData(key, { items: data.items, savedForLater: remainingSaved });
  return hydrateCart(data.items, remainingSaved);
};

export const clearCart = async (identity) => {
  const key = getCartKey(identity);
  const data = await readCartData(key);
  await writeCartData(key, { items: [], savedForLater: data.savedForLater });
  const hydrated = await hydrateCart([], data.savedForLater);
  return { ...hydrated, items: [], itemsCount: 0, subtotal: 0, currency: 'KES' };
};

export const mergeGuestCartIntoUser = async (userId, guestToken) => {
  if (!userId || typeof guestToken !== 'string' || !GUEST_TOKEN_PATTERN.test(guestToken)) return null;
  const client = requireRedis();
  const guestKey = `cart:${guestToken}`;
  const userKey = `cart:user:${userId}`;
  const [guestSerialized, userSerialized] = await client.mget(guestKey, userKey);
  const guestData = parseCartData(guestSerialized);
  const userData = parseCartData(userSerialized);
  const userItems = await initializeUserCart(userId, userKey, userSerialized);
  if (!guestData.items.length && !guestData.savedForLater.length) return null;

  const allItems = [...userItems, ...guestData.items, ...userData.savedForLater, ...guestData.savedForLater];
  const products = await loadProducts(allItems);
  const mergedItems = mergeCartItems(userItems, guestData.items, products);
  const mergedSaved = mergeCartItems(userData.savedForLater, guestData.savedForLater, products);
  const payload = mergedSaved.length > 0
    ? { items: mergedItems, savedForLater: mergedSaved }
    : mergedItems;
  const pipeline = client.multi();
  pipeline.set(userKey, JSON.stringify(payload), 'EX', CART_TTL_SECONDS);
  pipeline.del(guestKey);
  await pipeline.exec();
  return hydrateCart(mergedItems, mergedSaved);
};
