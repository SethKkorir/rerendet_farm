import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeCartProductId,
  ensureGuestCartToken,
  GUEST_CART_COOKIE,
  hashToken,
  mergeCartItems
} from '../services/cartService.js';
import {
  computeFunnelSummary,
  validateFunnelEventPayload
} from '../controllers/funnelController.js';

const productId = '64f1234567890abcdef12345';

test('merges guest quantities into the user cart and caps by available stock', () => {
  const variant = `${productId}|250g|Beans`;
  const products = new Map([[
    productId,
    {
      _id: productId,
      name: 'Coffee',
      isActive: true,
      sizes: [{ size: '250g', price: 1200 }],
      grindOptions: ['Beans', 'Ground'],
      inventory: { physicalStock: 5, reservedStock: 1 }
    }
  ]]);

  const merged = mergeCartItems(
    [{ productId: variant, qty: 2 }],
    [{ productId: variant, qty: 8 }],
    products
  );

  assert.deepEqual(merged, [{ productId: variant, qty: 4 }]);
  assert.deepEqual(Object.keys(merged[0]).sort(), ['productId', 'qty']);
});

test('keeps distinct variants but caps their combined quantity to product stock', () => {
  const beans = `${productId}|250g|Beans`;
  const ground = `${productId}|250g|Ground`;
  const products = new Map([[
    productId,
    {
      _id: productId,
      name: 'Coffee',
      isActive: true,
      sizes: [{ size: '250g', price: 1200 }],
      grindOptions: ['Beans', 'Ground'],
      inventory: { physicalStock: 3, reservedStock: 0 }
    }
  ]]);

  const merged = mergeCartItems(
    [{ productId: beans, qty: 2 }],
    [{ productId: ground, qty: 2 }],
    products
  );

  assert.deepEqual(merged, [
    { productId: beans, qty: 2 },
    { productId: ground, qty: 1 }
  ]);
  assert.deepEqual(decodeCartProductId(ground), {
    productId,
    size: '250g',
    grind: 'Ground'
  });
});

test('matches variants flexibly across casing and Whole Beans alias without dropping item', () => {
  const wholeBeansVariant = `${productId}|250G|Whole Beans`;
  const products = new Map([[
    productId,
    {
      _id: productId,
      name: 'Coffee',
      isActive: true,
      sizes: [{ size: '250g', price: 1200 }],
      grindOptions: ['Beans', 'Ground'],
      inventory: { physicalStock: 5, reservedStock: 0 }
    }
  ]]);

  const merged = mergeCartItems(
    [],
    [{ productId: wholeBeansVariant, qty: 1 }],
    products
  );

  assert.equal(merged.length, 1);
  assert.equal(merged[0].qty, 1);
});

test('issues a 43-char base64url guest_token cookie with httpOnly and SameSite=lax', () => {
  let setCookieArgs = null;
  const req = { cookies: {} };
  const res = {
    cookie(name, value, options) {
      setCookieArgs = { name, value, options };
    }
  };

  const token = ensureGuestCartToken(req, res);
  assert.equal(token.length, 43);
  assert.equal(setCookieArgs.name, GUEST_CART_COOKIE);
  assert.equal(setCookieArgs.options.httpOnly, true);
  assert.equal(setCookieArgs.options.sameSite, 'lax');
  assert.equal(setCookieArgs.options.path, '/');
  assert.equal(hashToken(token).length, 64);
});

test('funnel event validation rejects personal data and unknown event types', () => {
  const valid = validateFunnelEventPayload({
    sessionId: 'fs_1234567890abcdef',
    event: 'product_viewed',
    productId
  });
  assert.equal(valid.event, 'product_viewed');
  assert.equal(valid.productId, productId);

  assert.throws(
    () => validateFunnelEventPayload({
      sessionId: 'fs_1234567890abcdef',
      event: 'checkout_started',
      phone: '254712345678'
    }),
    /Disallowed field/
  );

  assert.throws(
    () => validateFunnelEventPayload({
      sessionId: '254712345678',
      event: 'checkout_started'
    }),
    /Personal identifiers/
  );
});

test('computeFunnelSummary aggregates daily counts and step-to-step conversion', () => {
  const summary = computeFunnelSummary([
    { sessionId: 's1__________', event: 'product_viewed', at: '2026-11-17T08:00:00Z' },
    { sessionId: 's2__________', event: 'product_viewed', at: '2026-11-17T08:05:00Z' },
    { sessionId: 's1__________', event: 'cart_viewed', at: '2026-11-17T08:10:00Z' },
    { sessionId: 's1__________', event: 'checkout_started', at: '2026-11-17T08:15:00Z' },
    { sessionId: 's1__________', event: 'details_completed', at: '2026-11-17T08:16:00Z' },
    { sessionId: 's1__________', event: 'payment_requested', at: '2026-11-17T08:17:00Z' },
    { sessionId: 's1__________', event: 'payment_succeeded', at: '2026-11-17T08:18:00Z' }
  ]);

  assert.equal(summary.totals.product_viewed, 2);
  assert.equal(summary.totals.cart_viewed, 1);
  const cartStep = summary.steps.find((s) => s.event === 'cart_viewed');
  assert.equal(cartStep.stepConversionPct, 50);
  assert.equal(cartStep.dropOffPct, 50);
});
