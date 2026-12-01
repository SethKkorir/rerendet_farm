import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatMpesaPhoneNumber,
  getMpesaCallbackValidationIssue,
  parseMpesaCallback
} from '../utils/mpesaUtils.js';

const successfulCallback = (overrides = {}) => ({
  Body: {
    stkCallback: {
      CheckoutRequestID: 'ws_CO_123',
      MerchantRequestID: 'merchant_123',
      ResultCode: 0,
      ResultDesc: 'Success',
      CallbackMetadata: {
        Item: [
          { Name: 'Amount', Value: 1250 },
          { Name: 'MpesaReceiptNumber', Value: 'QAB123XYZ' },
          { Name: 'PhoneNumber', Value: 254712345678 }
        ]
      },
      ...overrides
    }
  }
});

test('normalizes Kenyan M-Pesa phone number formats', () => {
  assert.equal(formatMpesaPhoneNumber('0712 345 678'), '254712345678');
  assert.equal(formatMpesaPhoneNumber('+254 712 345 678'), '254712345678');
  assert.equal(formatMpesaPhoneNumber('2540712345678'), '254712345678');
});

test('rejects invalid Kenyan M-Pesa phone numbers', () => {
  assert.throws(() => formatMpesaPhoneNumber('0712 345'));
  assert.throws(() => formatMpesaPhoneNumber(712345678));
});

test('rejects callback payloads with missing or empty result codes', () => {
  for (const ResultCode of [undefined, null, '']) {
    assert.throws(
      () => parseMpesaCallback(successfulCallback({ ResultCode })),
      /Invalid M-Pesa callback payload/
    );
  }
});

test('parses successful callback receipt metadata', () => {
  assert.deepEqual(parseMpesaCallback(successfulCallback()), {
    checkoutRequestId: 'ws_CO_123',
    merchantRequestId: 'merchant_123',
    resultCode: 0,
    resultDesc: 'Success',
    amount: 1250,
    receiptNumber: 'QAB123XYZ',
    transactionDate: undefined,
    phoneNumber: 254712345678
  });
});

test('requires successful callbacks to match order amount, phone, and receipt', () => {
  const callback = parseMpesaCallback(successfulCallback());
  const attempt = {
    merchantRequestId: 'merchant_123',
    expectedAmount: 1250,
    phoneNumber: '254712345678'
  };
  assert.equal(getMpesaCallbackValidationIssue(callback, attempt), null);
  assert.match(
    getMpesaCallbackValidationIssue(callback, { ...attempt, expectedAmount: 1200 }),
    /amount does not match/
  );
  assert.match(
    getMpesaCallbackValidationIssue(callback, { ...attempt, phoneNumber: '254700000000' }),
    /phone number does not match/
  );

  const missingReceipt = parseMpesaCallback(successfulCallback({
    CallbackMetadata: {
      Item: [
        { Name: 'Amount', Value: 1250 },
        { Name: 'PhoneNumber', Value: 254712345678 }
      ]
    }
  }));
  assert.match(
    getMpesaCallbackValidationIssue(missingReceipt, attempt),
    /receipt number/
  );
});
