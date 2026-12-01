/**
 * Generates a clean REC-... receipt number from an orderNumber (never an M-Pesa transaction code).
 */
export const formatOfficialReceiptNo = (order = {}) => {
  const rawReceipt = String(order?.receipt?.receiptNumber || '').trim().replace(/^#/, '');
  if (/^REC-/i.test(rawReceipt)) {
    return rawReceipt.toUpperCase();
  }

  const trimmedOrder = String(order?.orderNumber || '').trim().replace(/^#/, '');
  if (/^(RF|ORD)-/i.test(trimmedOrder)) {
    return trimmedOrder.replace(/^(RF|ORD)-/i, 'REC-').toUpperCase();
  }
  const digits = trimmedOrder.replace(/[^0-9-]/g, '').replace(/^-+|-+$/g, '');
  if (digits) {
    return `REC-${digits}`;
  }
  return 'REC-2026-0001';
};

/**
 * Resolves both the official REC-... receipt number and the separate M-Pesa / gateway transaction ref.
 */
export const resolveReceiptIdentifiers = (order = {}) => {
  const rawReceipt = String(order?.receipt?.receiptNumber || '').trim().replace(/^#/, '');
  const isOfficialRec = /^REC-/i.test(rawReceipt);
  const cleanReceiptNo = formatOfficialReceiptNo(order);

  const candidateRefs = [
    order?.paymentConfirmation?.mpesaCode,
    Array.isArray(order?.paymentConfirmations) && order.paymentConfirmations.length > 0
      ? order.paymentConfirmations[order.paymentConfirmations.length - 1]?.mpesaCode
      : null,
    order?.transactionId && !/^#?REC-/i.test(String(order.transactionId)) ? order.transactionId : null,
    !isOfficialRec && rawReceipt ? rawReceipt : null,
    order?.paymentReporting?.mpesaCode
  ];

  let transactionRef = null;
  for (const cand of candidateRefs) {
    const val = String(cand || '').trim();
    if (val && !/^#?REC-/i.test(val) && !/^COD-/i.test(val)) {
      transactionRef = val;
      break;
    }
  }

  return { cleanReceiptNo, transactionRef };
};
