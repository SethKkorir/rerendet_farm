export const formatMpesaPhoneNumber = (phone) => {
  if (typeof phone !== 'string') {
    throw new Error('Enter a valid Kenyan M-Pesa phone number.');
  }

  let cleaned = phone.replace(/\D/g, '');

  if (cleaned.startsWith('2540')) {
    cleaned = `254${cleaned.slice(4)}`;
  } else if (cleaned.startsWith('0')) {
    cleaned = `254${cleaned.slice(1)}`;
  } else if (cleaned.startsWith('7') || cleaned.startsWith('1')) {
    cleaned = `254${cleaned}`;
  }

  if (!/^254[17]\d{8}$/.test(cleaned)) {
    throw new Error('Enter a valid Kenyan M-Pesa phone number.');
  }

  return cleaned;
};

export const parseMpesaCallback = (body) => {
  const callback = body?.Body?.stkCallback;
  const checkoutRequestId = callback?.CheckoutRequestID;
  const merchantRequestId = callback?.MerchantRequestID;
  const rawResultCode = callback?.ResultCode;
  const resultCode = typeof rawResultCode === 'number'
    ? rawResultCode
    : typeof rawResultCode === 'string' && rawResultCode.trim()
      ? Number(rawResultCode)
      : Number.NaN;

  if (
    !callback ||
    typeof checkoutRequestId !== 'string' ||
    !checkoutRequestId.trim() ||
    typeof merchantRequestId !== 'string' ||
    !merchantRequestId.trim() ||
    !Number.isInteger(resultCode)
  ) {
    throw new Error('Invalid M-Pesa callback payload.');
  }

  const items = Array.isArray(callback.CallbackMetadata?.Item)
    ? callback.CallbackMetadata.Item
    : [];
  const valueFor = (name) => items.find((item) => item?.Name === name)?.Value;

  return {
    checkoutRequestId: checkoutRequestId.trim(),
    merchantRequestId: merchantRequestId.trim(),
    resultCode,
    resultDesc: String(callback.ResultDesc || ''),
    amount: Number(valueFor('Amount')),
    receiptNumber: valueFor('MpesaReceiptNumber'),
    transactionDate: valueFor('TransactionDate'),
    phoneNumber: valueFor('PhoneNumber')
  };
};

export const getMpesaCallbackValidationIssue = (callback, attempt) => {
  if (
    attempt.merchantRequestId &&
    callback.merchantRequestId !== attempt.merchantRequestId
  ) {
    return 'Merchant request ID does not match the initiated payment.';
  }

  if (callback.resultCode !== 0) {
    return null;
  }

  if (!Number.isFinite(callback.amount) || callback.amount <= 0) {
    return 'Successful callback is missing a valid amount.';
  }

  if (Math.round(Number(callback.amount)) !== Math.round(Number(attempt.expectedAmount))) {
    return 'Callback amount does not match the order amount.';
  }

  if (typeof callback.receiptNumber !== 'string' || !callback.receiptNumber.trim()) {
    return 'Successful callback is missing the M-Pesa receipt number.';
  }

  try {
    if (formatMpesaPhoneNumber(String(callback.phoneNumber || '')) !== attempt.phoneNumber) {
      return 'Callback phone number does not match the requested phone number.';
    }
  } catch {
    return 'Successful callback is missing a valid phone number.';
  }

  return null;
};

export const getMpesaTransactionCodeRegex = () => {
  const pattern = process.env.MPESA_TRANSACTION_CODE_REGEX?.trim() || '^[A-Z0-9]{8,12}$';
  try {
    return new RegExp(pattern);
  } catch {
    return /^[A-Z0-9]{8,12}$/;
  }
};

export const normalizeMpesaTransactionCode = (rawCode) => {
  if (typeof rawCode !== 'string') return '';
  return rawCode.trim().toUpperCase();
};

export const isValidMpesaTransactionCode = (rawCode) => {
  const normalized = normalizeMpesaTransactionCode(rawCode);
  if (!normalized) return false;
  const regex = getMpesaTransactionCodeRegex();
  return regex.test(normalized);
};

