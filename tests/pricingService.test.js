import test from 'node:test';
import assert from 'node:assert/strict';
import { computeTotals, PricingError } from '../services/pricingService.js';
import { KENYA_COUNTY_DEFAULT_FEES } from '../models/DeliveryZone.js';
import Order from '../models/Order.js';
import CheckoutDraft from '../models/CheckoutDraft.js';

const productId = '64f1234567890abcdef12345';

const sampleProducts = [
  {
    _id: productId,
    name: 'Rerendet AA Reserve',
    isActive: true,
    price: 750,
    sizes: [
      { size: '250g', price: 750 },
      { size: '500g', price: 1400 }
    ],
    inventory: { physicalStock: 10, reservedStock: 2 }
  }
];

const mockLoaders = {
  loadProducts: async () => sampleProducts,
  loadCoupon: async (code) => {
    if (code === 'SAVE10') {
      return {
        code: 'SAVE10',
        isActive: true,
        discountType: 'percentage',
        discountAmount: 10,
        expiryDate: new Date(Date.now() + 86400000),
        usageLimit: 100,
        usedCount: 5,
        minOrderAmount: 500
      };
    }
    if (code === 'EXPIRED') {
      return {
        code: 'EXPIRED',
        isActive: true,
        discountType: 'fixed',
        discountAmount: 200,
        expiryDate: new Date(Date.now() - 86400000),
        usageLimit: 100,
        usedCount: 0,
        minOrderAmount: 0
      };
    }
    return null;
  },
  loadDeliveryZone: async (county, town) => {
    if (county.toLowerCase() === 'nairobi' && town.toLowerCase() === 'westlands') {
      return { county: 'Nairobi', area: 'Westlands', fee: 200 };
    }
    const found = KENYA_COUNTY_DEFAULT_FEES.find(
      (z) => z.county.toLowerCase() === county.toLowerCase()
    );
    return found ? { county: found.county, area: null, fee: found.fee } : null;
  }
};

test('DeliveryZone default list contains all 47 Kenyan counties', () => {
  const uniqueCounties = new Set(KENYA_COUNTY_DEFAULT_FEES.map((z) => z.county));
  assert.equal(uniqueCounties.size, 47);
});

test('computeTotals uses rates and free shipping threshold configured in Admin Settings', async () => {
  const customSettings = {
    countyShipping: [
      { county: 'Bomet', price: 175 },
      { county: 'Nairobi', price: 350 }
    ],
    payment: {
      freeShippingThreshold: 3000,
      shippingPrice: 500
    }
  };

  const resBomet = await computeTotals({
    cartItems: [{ productId, qty: 1 }], // 750
    county: 'Bomet',
    loaders: {
      ...mockLoaders,
      loadSettings: async () => customSettings,
      loadDeliveryZone: null
    }
  });
  assert.equal(resBomet.deliveryFee, 175);
  assert.equal(resBomet.total, 925);

  const resNairobi = await computeTotals({
    cartItems: [{ productId, qty: 1 }], // 750
    county: 'Nairobi',
    loaders: {
      ...mockLoaders,
      loadSettings: async () => customSettings,
      loadDeliveryZone: null
    }
  });
  assert.equal(resNairobi.deliveryFee, 350);
  assert.equal(resNairobi.total, 1100);

  const resFree = await computeTotals({
    cartItems: [{ productId: `${productId}|500g|Beans`, qty: 3 }], // 1400 * 3 = 4200 (>= 3000)
    county: 'Nairobi',
    loaders: {
      ...mockLoaders,
      loadSettings: async () => customSettings,
      loadDeliveryZone: null
    }
  });
  assert.equal(resFree.deliveryFee, 0);
  assert.equal(resFree.total, 4200);
});

test('computeTotals ignores client price/fee tampering and flags priceChanged', async () => {
  const result = await computeTotals({
    cartItems: [
      { productId: `${productId}|250g|Beans`, qty: 2, unitPrice: 10 } // tampered client price
    ],
    county: 'Nairobi',
    town: 'Kilimani',
    clientDisplayedTotal: 20,
    loaders: mockLoaders
  });

  assert.equal(result.itemsTotal, 1500);
  assert.equal(result.deliveryFee, 250);
  assert.equal(result.total, 1750);
  assert.equal(result.priceChanged, true);
});

test('computeTotals returns null deliveryFee and null total when county is not chosen yet', async () => {
  const result = await computeTotals({
    cartItems: [{ productId, qty: 2 }],
    county: '',
    loaders: mockLoaders
  });

  assert.equal(result.itemsTotal, 1500);
  assert.equal(result.deliveryFee, null);
  assert.equal(result.total, null);
});

test('computeTotals applies town-specific DeliveryZone fee, percentage promo rounding, and free delivery threshold', async () => {
  const result = await computeTotals({
    cartItems: [{ productId: `${productId}|500g|Beans`, qty: 2 }], // 2800
    county: 'Nairobi',
    town: 'Westlands',
    promoCode: 'save10', // 10% = 280 -> net 2520
    freeDeliveryThreshold: 2500,
    loaders: mockLoaders
  });

  assert.equal(result.itemsTotal, 2800);
  assert.equal(result.discount, 280);
  assert.equal(result.deliveryFee, 0);
  assert.equal(result.total, 2520);
  assert.equal(result.promoCode, 'SAVE10');
});

test('computeTotals handles invalid or expired promo code with 0 discount and non-blocking message', async () => {
  const result = await computeTotals({
    cartItems: [{ productId, qty: 1 }],
    county: 'Bomet',
    promoCode: 'EXPIRED',
    loaders: mockLoaders
  });

  assert.equal(result.discount, 0);
  assert.equal(result.promoCode, null);
  assert.match(result.promoMessage, /expired/i);
  assert.equal(result.deliveryFee, 150);
  assert.equal(result.total, 900);
});

test('computeTotals throws typed errors for insufficient stock and unknown delivery zone', async () => {
  await assert.rejects(
    () => computeTotals({
      cartItems: [{ productId, qty: 9 }], // available is 10 - 2 = 8
      county: 'Bomet',
      loaders: mockLoaders
    }),
    (err) => err instanceof PricingError && err.code === 'INSUFFICIENT_STOCK' && err.details.lineIndex === 0
  );

  await assert.rejects(
    () => computeTotals({
      cartItems: [{ productId, qty: 1 }],
      county: 'Atlantis',
      loaders: mockLoaders
    }),
    (err) => err instanceof PricingError && err.code === 'NO_DELIVERY_ZONE'
  );
});

test('Order schema supports guest orders without userId or legacy required fields and CheckoutDraft defaults contactConsent to false', async () => {
  const guestOrder = new Order({
    orderNumber: 'RF-2026-000123',
    guestTokenHash: 'a'.repeat(64),
    accessTokenHash: 'b'.repeat(64),
    contact: { name: 'Wanjiku Kamau', phone: '254712345678' },
    shipping: { county: 'Bomet', town: 'Bomet Town', address: 'Green House, 2nd Floor' },
    items: [{ productId, name: 'Rerendet AA Reserve', unitPrice: 750, qty: 2 }],
    itemsTotal: 1500,
    discount: 0,
    deliveryFee: 150,
    total: 1650,
    paymentMethod: 'mpesa',
    status: 'pending_payment'
  });

  await guestOrder.validate();
  assert.equal(guestOrder.userId, null);
  assert.equal(guestOrder.status, 'pending_payment');
  assert.equal(guestOrder.subtotal, 1500);
  assert.equal(guestOrder.shippingCost, 150);
  assert.equal(guestOrder.shippingAddress.name, 'Wanjiku Kamau');

  const draft = new CheckoutDraft({
    guestTokenHash: 'c'.repeat(64),
    phone: '254712345678',
    name: 'Wanjiku Kamau'
  });
  await draft.validate();
  assert.equal(draft.contactConsent, false);
});
