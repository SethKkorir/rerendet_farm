import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeCartProductId, mergeCartItems } from '../services/cartService.js';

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
