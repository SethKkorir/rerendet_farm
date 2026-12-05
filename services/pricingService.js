import mongoose from 'mongoose';
import Product from '../models/Product.js';
import Coupon from '../models/Coupon.js';
import DeliveryZone, { seedDefaultDeliveryZones } from '../models/DeliveryZone.js';
import { decodeCartProductId } from './cartService.js';
import { normalizeCountyKey } from '../utils/kenyaLocations.js';

export class PricingError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'PricingError';
    this.code = code;
    this.statusCode = details.statusCode || 400;
    this.details = details;
  }
}

const getAvailableStock = (product) => Math.max(
  0,
  (product.inventory?.physicalStock ?? product.inventory?.stock ?? 0) -
    (product.inventory?.reservedStock ?? 0)
);

const getVariantUnitPrice = (product, size = '') => {
  if (Array.isArray(product.sizes) && product.sizes.length > 0) {
    const cleanSize = String(size || '').trim().toLowerCase();
    const matched = cleanSize
      ? product.sizes.find((opt) => String(opt.size || '').trim().toLowerCase() === cleanSize)
      : product.sizes[0];
    if (!matched) {
      throw new PricingError(
        'INVALID_VARIANT',
        `The selected size "${size}" for ${product.name} is no longer available.`,
        { statusCode: 409, productId: String(product._id), productName: product.name }
      );
    }
    return Math.round(Number(matched.price) || 0);
  }
  return Math.round(Number(product.price) || 0);
};

export const getFreeDeliveryThreshold = (overrideThreshold) => {
  if (overrideThreshold !== undefined && overrideThreshold !== null && overrideThreshold !== '') {
    const parsed = Number(overrideThreshold);
    if (Number.isFinite(parsed) && parsed > 0) return Math.round(parsed);
  }
  const envVal = process.env.FREE_DELIVERY_THRESHOLD;
  if (envVal !== undefined && envVal !== null && String(envVal).trim() !== '') {
    const parsed = Number(envVal);
    if (Number.isFinite(parsed) && parsed > 0) return Math.round(parsed);
  }
  return null;
};

/**
 * Single source of truth for cart/order pricing.
 * Never trusts client-supplied unit prices, discounts, delivery fees, or totals.
 */
export const computeTotals = async ({
  cartItems = [],
  county = '',
  subCounty = '',
  town = '',
  promoCode = '',
  clientDisplayedTotal = null,
  freeDeliveryThreshold: customFreeThreshold,
  loaders = {}
} = {}) => {
  if (!Array.isArray(cartItems) || cartItems.length === 0) {
    throw new PricingError('EMPTY_CART', 'Your cart is empty.', { statusCode: 400 });
  }

  const parsedLines = cartItems.map((raw, index) => {
    const rawId = raw?.productId || raw?.product?._id || raw?.product || raw?._id;
    const qty = Number(raw?.qty ?? raw?.quantity);
    if (!Number.isInteger(qty) || qty < 1 || qty > 1000) {
      throw new PricingError(
        'INVALID_QUANTITY',
        `Invalid quantity at line ${index + 1}. Quantity must be a positive whole number.`,
        { statusCode: 400, lineIndex: index, productId: rawId ? String(rawId) : null }
      );
    }

    let decoded;
    try {
      decoded = decodeCartProductId(String(rawId || ''));
    } catch {
      throw new PricingError(
        'INVALID_PRODUCT',
        `Invalid product identifier at line ${index + 1}.`,
        { statusCode: 400, lineIndex: index, productId: rawId ? String(rawId) : null }
      );
    }

    return {
      lineIndex: index,
      rawProductId: String(rawId),
      productId: decoded.productId,
      size: raw?.size || decoded.size || '',
      grind: raw?.grind || decoded.grind || '',
      qty,
      clientUnitPrice: raw?.unitPrice !== undefined ? Number(raw.unitPrice) : (raw?.price !== undefined ? Number(raw.price) : null)
    };
  });

  // 1. Load products from MongoDB (or injected loader for tests)
  const uniqueProductIds = [...new Set(parsedLines.map((l) => l.productId))];
  const productsList = loaders.loadProducts
    ? await loaders.loadProducts(uniqueProductIds)
    : await Product.find({ _id: { $in: uniqueProductIds } })
        .select('name images price sizes inventory isActive grindOptions')
        .lean();

  const productMap = new Map(productsList.map((p) => [String(p._id), p]));

  // Aggregate requested quantity per base product to verify against available stock
  const cumulativeQtyByProduct = new Map();
  const normalizedItems = [];
  let itemsTotal = 0;
  let itemPriceChanged = false;

  for (const line of parsedLines) {
    const product = productMap.get(line.productId);
    if (!product || product.isActive === false) {
      throw new PricingError(
        'PRODUCT_UNAVAILABLE',
        `Item at line ${line.lineIndex + 1}${product?.name ? ` (${product.name})` : ''} is no longer available.`,
        {
          statusCode: 409,
          lineIndex: line.lineIndex,
          productId: line.productId,
          productName: product?.name || null
        }
      );
    }

    const available = getAvailableStock(product);
    const nextCumulative = (cumulativeQtyByProduct.get(line.productId) || 0) + line.qty;
    if (available < nextCumulative) {
      throw new PricingError(
        'INSUFFICIENT_STOCK',
        available <= 0
          ? `${product.name} is out of stock.`
          : `Only ${available} of ${product.name} left in stock.`,
        {
          statusCode: 409,
          lineIndex: line.lineIndex,
          productId: line.productId,
          productName: product.name,
          availableStock: available,
          requestedQty: nextCumulative
        }
      );
    }
    cumulativeQtyByProduct.set(line.productId, nextCumulative);

    const unitPrice = getVariantUnitPrice(product, line.size);
    if (line.clientUnitPrice !== null && Number.isFinite(line.clientUnitPrice) && Math.round(line.clientUnitPrice) !== unitPrice) {
      itemPriceChanged = true;
    }

    const lineTotal = unitPrice * line.qty;
    itemsTotal += lineTotal;

    const effectiveSize = line.size || product.sizes?.[0]?.size || 'Standard';
    const image = product.images?.[0]?.url || (typeof product.images?.[0] === 'string' ? product.images[0] : '/default-product.jpg');

    normalizedItems.push({
      productId: product._id,
      product: product._id,
      name: product.name,
      unitPrice,
      price: unitPrice,
      qty: line.qty,
      quantity: line.qty,
      size: effectiveSize,
      grind: line.grind || undefined,
      image,
      itemTotal: lineTotal
    });
  }

  itemsTotal = Math.round(itemsTotal);

  // 2. Validate promo code server-side (never blocks checkout if invalid)
  let discount = 0;
  let promoMessage = null;
  let appliedPromoCode = null;
  const cleanPromo = String(promoCode || '').trim().toUpperCase();

  if (cleanPromo) {
    const coupon = loaders.loadCoupon
      ? await loaders.loadCoupon(cleanPromo)
      : await Coupon.findOne({ code: cleanPromo }).lean();

    const now = new Date();
    if (!coupon || !coupon.isActive) {
      promoMessage = 'Promo code is invalid or inactive.';
    } else if (coupon.expiryDate && new Date(coupon.expiryDate) < now) {
      promoMessage = 'Promo code has expired.';
    } else if (typeof coupon.usageLimit === 'number' && (coupon.usedCount || 0) >= coupon.usageLimit) {
      promoMessage = 'Promo code usage limit has been reached.';
    } else if (typeof coupon.minOrderAmount === 'number' && itemsTotal < coupon.minOrderAmount) {
      promoMessage = `Promo code requires a minimum order of KES ${Math.round(coupon.minOrderAmount).toLocaleString()}.`;
    } else {
      if (coupon.discountType === 'percentage') {
        discount = Math.round((itemsTotal * Number(coupon.discountAmount || 0)) / 100);
      } else {
        discount = Math.round(Number(coupon.discountAmount || 0));
      }
      discount = Math.max(0, Math.min(discount, itemsTotal));
      appliedPromoCode = cleanPromo;
      promoMessage = `Promo code ${cleanPromo} applied.`;
    }
  }

  // 3. Delivery fee lookup
  const cleanCounty = String(county || '').trim();
  const cleanSubCounty = String(subCounty || '').trim();
  const cleanTown = String(town || '').trim();

  let settings = null;
  if (loaders.loadSettings) {
    settings = await loaders.loadSettings();
  } else if (mongoose.connection?.readyState === 1) {
    try {
      const { getSettings } = await import('./settingsService.js');
      settings = await getSettings();
    } catch {
      // In isolated environments without DB connection
    }
  }

  const freeDeliveryThreshold = getFreeDeliveryThreshold(
    customFreeThreshold ?? settings?.payment?.freeShippingThreshold
  );

  let deliveryFee = null;
  let total = null;

  if (cleanCounty) {
    let fee = null;

    // A. Explicit test / custom loader support
    if (loaders.loadDeliveryZone) {
      const zone = await loaders.loadDeliveryZone(cleanCounty, cleanTown);
      if (zone && typeof zone.fee === 'number') {
        fee = Math.round(zone.fee);
      }
    }

    // B. Primary source of truth: Admin Dashboard Settings (Settings.countyShipping + optional subCounty/town overrides)
    if (fee === null && Array.isArray(settings?.countyShipping) && settings.countyShipping.length > 0) {
      const normalizedCleanCounty = normalizeCountyKey(cleanCounty);
      const countyEntry = settings.countyShipping.find(
        (entry) => normalizeCountyKey(entry?.county) === normalizedCleanCounty
      );
      if (countyEntry) {
        const overrides = Array.isArray(countyEntry.overrides) ? countyEntry.overrides : [];
        const normSub = normalizeCountyKey(cleanSubCounty);
        const normTown = normalizeCountyKey(cleanTown);

        let matchedOverride = null;
        if (normTown && overrides.length > 0) {
          matchedOverride =
            (normSub && overrides.find((ov) =>
              normalizeCountyKey(ov?.town) === normTown &&
              normalizeCountyKey(ov?.subCounty) === normSub
            )) ||
            overrides.find((ov) => normalizeCountyKey(ov?.town) === normTown) ||
            null;
        }
        if (!matchedOverride && normSub && overrides.length > 0) {
          matchedOverride = overrides.find((ov) =>
            normalizeCountyKey(ov?.subCounty) === normSub && !String(ov?.town || '').trim()
          ) || null;
        }

        const resolvedPrice = matchedOverride?.price ?? countyEntry.price;
        if (typeof resolvedPrice === 'number' && !isNaN(resolvedPrice)) {
          fee = Math.round(resolvedPrice);
        }
      }
    }

    // C. Fallback: DeliveryZone MongoDB collection (only when DB is connected)
    if (fee === null && mongoose.connection?.readyState === 1) {
      try {
        await seedDefaultDeliveryZones();
        const escapedCounty = cleanCounty.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const countyRegex = new RegExp(`^${escapedCounty}$`, 'i');

        let zone = null;
        if (cleanTown) {
          const escapedTown = cleanTown.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const townRegex = new RegExp(`^${escapedTown}$`, 'i');
          zone = await DeliveryZone.findOne({ county: countyRegex, area: townRegex, isActive: true }).lean();
        }
        if (!zone) {
          zone = await DeliveryZone.findOne({ county: countyRegex, area: null, isActive: true }).lean();
        }
        if (!zone) {
          const normalizedCleanCounty = normalizeCountyKey(cleanCounty);
          const defaultZones = await DeliveryZone.find({ area: null, isActive: true }).lean();
          zone = defaultZones.find((z) => normalizeCountyKey(z.county) === normalizedCleanCounty) || null;
        }
        if (zone && typeof zone.fee === 'number') {
          fee = Math.round(zone.fee);
        }
      } catch {}
    }

    // D. Fallback: Admin Standard Shipping Fee (Settings.payment.shippingPrice)
    if (fee === null && typeof settings?.payment?.shippingPrice === 'number' && !isNaN(settings.payment.shippingPrice)) {
      fee = Math.round(settings.payment.shippingPrice);
    }

    if (fee === null) {
      throw new PricingError(
        'NO_DELIVERY_ZONE',
        `Delivery to "${cleanCounty}" is not currently covered automatically. Please contact us on WhatsApp.`,
        { statusCode: 422, county: cleanCounty, town: cleanTown || null }
      );
    }

    const netAfterDiscount = Math.max(0, itemsTotal - discount);
    if (freeDeliveryThreshold !== null && netAfterDiscount >= freeDeliveryThreshold) {
      deliveryFee = 0;
    } else {
      deliveryFee = fee;
    }

    total = Math.max(0, netAfterDiscount + deliveryFee);
  }

  const clientTotalNumber = clientDisplayedTotal !== null && clientDisplayedTotal !== undefined && clientDisplayedTotal !== ''
    ? Number(clientDisplayedTotal)
    : null;

  const priceChanged = Boolean(
    itemPriceChanged ||
    (clientTotalNumber !== null && Number.isFinite(clientTotalNumber) && total !== null && Math.round(clientTotalNumber) !== total)
  );

  return {
    items: normalizedItems,
    itemsTotal,
    discount,
    deliveryFee,
    total,
    freeDeliveryThreshold,
    promoCode: appliedPromoCode,
    promoMessage,
    priceChanged,
    currency: 'KES'
  };
};

export default {
  PricingError,
  computeTotals,
  getFreeDeliveryThreshold
};
