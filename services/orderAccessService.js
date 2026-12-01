import { timingSafeEqual } from 'node:crypto';
import { hashToken } from './cartService.js';
import { formatMpesaPhoneNumber } from '../utils/mpesaUtils.js';

export const constantTimeEqualHex = (hashA, hashB) => {
  if (typeof hashA !== 'string' || typeof hashB !== 'string') return false;
  if (hashA.length !== 64 || hashB.length !== 64) return false;
  try {
    const bufA = Buffer.from(hashA, 'hex');
    const bufB = Buffer.from(hashB, 'hex');
    if (bufA.length !== 32 || bufB.length !== 32) return false;
    return timingSafeEqual(bufA, bufB);
  } catch {
    return false;
  }
};

export const canAccessOrder = (order, req = {}) => {
  if (!order) return false;

  // 1. Admin / privileged staff access
  const user = req.user;
  if (
    user &&
    (user.isAdmin === true ||
      user.userType === 'admin' ||
      ['admin', 'super-admin', 'super_admin', 'owner', 'fulfillment_staff'].includes(user.role))
  ) {
    return true;
  }

  // 2. Logged-in user who placed the order
  const orderUserId = order.userId || order.user?._id || order.user;
  if (user?._id && orderUserId && String(orderUserId) === String(user._id)) {
    return true;
  }
  // 2b. Logged-in user whose registered email or phone matches the order
  if (user && (
    (user.email && (order.contact?.email?.toLowerCase() === user.email.toLowerCase() || order.shippingAddress?.email?.toLowerCase() === user.email.toLowerCase())) ||
    (user.phone && (order.contact?.phone === user.phone || order.shippingAddress?.phone === user.phone))
  )) {
    return true;
  }

  // 3. Same guest session that placed the order
  const guestToken = req.guest?.token || req.cookies?.guest_token;
  if (guestToken && order.guestTokenHash) {
    const reqGuestHash = hashToken(guestToken);
    if (reqGuestHash && constantTimeEqualHex(reqGuestHash, order.guestTokenHash)) {
      return true;
    }
  }

  // 4. Valid accessToken from confirmation/SMS link (query, header, or body)
  const rawAccessToken =
    req.query?.token ||
    req.query?.accessToken ||
    req.headers?.['x-order-access-token'] ||
    req.body?.accessToken ||
    req.body?.token;

  if (typeof rawAccessToken === 'string' && rawAccessToken.trim() && order.accessTokenHash) {
    const candidateHash = hashToken(rawAccessToken.trim());
    if (candidateHash && constantTimeEqualHex(candidateHash, order.accessTokenHash)) {
      return true;
    }
  }

  // 5. Track-order lookup using unique tracking code directly (tracking code is a bearer credential for parcel progress)
  const lookupCandidate = String(
    req.params?.id ||
    req.params?.code ||
    req.query?.trackingNumber ||
    req.query?.code ||
    req.body?.trackingNumber ||
    ''
  ).trim().replace(/^#/, '');

  if (
    order.trackingNumber &&
    lookupCandidate &&
    lookupCandidate.toUpperCase() === String(order.trackingNumber).trim().toUpperCase()
  ) {
    return true;
  }

  // 6. Track-order lookup using orderNumber + normalized phone
  const lookupPhone = req.query?.phone || req.body?.phone;
  const lookupOrderNumber = req.params?.id || req.query?.orderNumber || req.body?.orderNumber;
  if (
    lookupPhone &&
    lookupOrderNumber &&
    (
      String(lookupOrderNumber).trim().toUpperCase().replace(/^#/, '') === String(order.orderNumber || '').toUpperCase().replace(/^#/, '') ||
      String(lookupOrderNumber).trim() === String(order._id || '')
    )
  ) {
    try {
      const normalizedLookup = formatMpesaPhoneNumber(String(lookupPhone));
      const orderPhone = formatMpesaPhoneNumber(
        String(order.contact?.phone || order.shippingAddress?.phone || '')
      );
      if (normalizedLookup === orderPhone) {
        return true;
      }
    } catch {
      // Fallback: compare last 9 digits directly
      const digitsLookup = String(lookupPhone).replace(/\D/g, '').slice(-9);
      const digitsOrder = String(order.contact?.phone || order.shippingAddress?.phone || '').replace(/\D/g, '').slice(-9);
      if (digitsLookup && digitsOrder && digitsLookup === digitsOrder) {
        return true;
      }
      return false;
    }
  }

  return false;
};

export const ORDER_NOT_FOUND_RESPONSE = {
  success: false,
  message: 'Order not found.'
};
