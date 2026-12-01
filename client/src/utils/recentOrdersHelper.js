// client/src/utils/recentOrdersHelper.js
// Manages recent guest/customer orders stored locally on this device

export const RECENT_ORDERS_KEY = 'rf_recent_orders_v1';
export const SESSION_PAY_STATE_KEY = 'rf_checkout_payment_state_v1';
export const LOCAL_DRAFT_KEY = 'rf_checkout_draft_v1';

export const saveRecentOrder = (order, token = '') => {
  if (!order) return;
  const num = order.orderNumber || order.orderId;
  if (!num) return;

  try {
    const raw = localStorage.getItem(RECENT_ORDERS_KEY);
    const existing = raw ? JSON.parse(raw) : [];

    const phone =
      order.contact?.phone ||
      order.shippingAddress?.phone ||
      order.phone ||
      '';

    const items = order.items || [];
    const firstItem = items[0];
    const itemName =
      firstItem?.product?.name ||
      firstItem?.name ||
      'Rerendet Highland Coffee';
    const totalItems = items.reduce((sum, it) => sum + (it.quantity || 1), 0);

    const record = {
      orderNumber: String(num).replace(/^#/, ''),
      orderId: order._id || order.id || num,
      trackingNumber: order.trackingNumber || '',
      total: order.total || order.subtotal || 0,
      currency: 'KES',
      createdAt: order.createdAt || new Date().toISOString(),
      status: order.status || (order.paymentStatus === 'paid' ? 'paid' : 'pending_payment'),
      paymentStatus: order.paymentStatus || 'pending',
      fulfillmentStatus: order.fulfillmentStatus || 'unfulfilled',
      phone: String(phone).replace(/\D/g, ''),
      token: token || order.accessToken || '',
      firstItemName: itemName,
      itemCount: totalItems || 1
    };

    const deduped = existing.filter(
      (o) => String(o.orderNumber).replace(/^#/, '') !== record.orderNumber
    );

    const updated = [record, ...deduped].slice(0, 5);
    localStorage.setItem(RECENT_ORDERS_KEY, JSON.stringify(updated));
  } catch {}
};

export const getRecentOrders = () => {
  try {
    const raw = localStorage.getItem(RECENT_ORDERS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
};

export const getActiveDeviceOrder = () => {
  try {
    // 1. Check recent orders first (updated with latest status like 'paid', 'packed', etc.)
    const recents = getRecentOrders();
    if (recents.length > 0) {
      const mostRecent = recents[0];
      const orderDate = new Date(mostRecent.createdAt).getTime();
      const now = Date.now();
      // If within last 14 days, treat as active/trackable
      if (now - orderDate < 14 * 24 * 60 * 60 * 1000) {
        return mostRecent;
      }
    }

    // 2. Fallback to session state if recent orders list is empty
    const sessionRaw = sessionStorage.getItem(SESSION_PAY_STATE_KEY);
    if (sessionRaw) {
      const parsed = JSON.parse(sessionRaw);
      if (parsed?.orderNumber || parsed?.orderId) {
        return {
          orderNumber: String(parsed.orderNumber || parsed.orderId).replace(/^#/, ''),
          orderId: parsed._id || parsed.orderId,
          trackingNumber: parsed.trackingNumber || '',
          total: parsed.total || 0,
          currency: 'KES',
          createdAt: parsed.createdAt || new Date().toISOString(),
          status: parsed.status || parsed.paymentStatus || 'pending_payment',
          paymentStatus: parsed.paymentStatus || 'pending',
          fulfillmentStatus: parsed.fulfillmentStatus || 'unfulfilled',
          phone: String(parsed.phone || '').replace(/\D/g, ''),
          token: parsed.accessToken || '',
          firstItemName: parsed.items?.[0]?.product?.name || parsed.items?.[0]?.name || 'Rerendet Highland Coffee',
          itemCount: parsed.items?.length || 1,
          isLiveSession: true
        };
      }
    }
  } catch {}
  return null;
};

export const getSavedCustomerPhone = () => {
  try {
    const draftRaw = localStorage.getItem(LOCAL_DRAFT_KEY);
    if (draftRaw) {
      const parsed = JSON.parse(draftRaw);
      if (parsed?.phone) return String(parsed.phone).replace(/\D/g, '');
    }
  } catch {}

  const active = getActiveDeviceOrder();
  if (active?.phone) return active.phone;

  return '';
};
