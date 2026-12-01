// client/src/utils/funnelTracker.js
import API from '../api/api';

const SESSION_STORAGE_KEY = 'rf_funnel_session_id';

const generateRandomId = () => {
  if (typeof window !== 'undefined' && window.crypto?.getRandomValues) {
    const bytes = new Uint8Array(16);
    window.crypto.getRandomValues(bytes);
    return 'fs_' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }
  return 'fs_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
};

export const getFunnelSessionId = () => {
  if (typeof window === 'undefined') return 'fs_server_fallback_0001';
  try {
    let id = sessionStorage.getItem(SESSION_STORAGE_KEY) || localStorage.getItem(SESSION_STORAGE_KEY);
    if (!id || !/^[A-Za-z0-9_-]{12,64}$/.test(id)) {
      id = generateRandomId();
    }
    sessionStorage.setItem(SESSION_STORAGE_KEY, id);
    localStorage.setItem(SESSION_STORAGE_KEY, id);
    return id;
  } catch {
    return generateRandomId();
  }
};

export const trackFunnelEvent = (event, { productId } = {}) => {
  try {
    const sessionId = getFunnelSessionId();
    const payload = { sessionId, event };
    if (productId) {
      payload.productId = String(productId).split('|')[0];
    }
    API.post('/events', payload).catch(() => {});
  } catch {
    // Non-blocking telemetry
  }
};
