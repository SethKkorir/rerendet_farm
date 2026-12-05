import React, { useContext, useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { AppContext } from '../../context/AppContext';
import {
  FaLock,
  FaCheck,
  FaExclamationTriangle,
  FaRedo,
  FaShoppingBag
} from 'react-icons/fa';
import BrandLoader from '../UI/BrandLoader';
import RefundPolicyModal from './RefundPolicyModal';
import './Checkout.css';
import {
  KENYA_LOCATIONS,
  fetchKenyaLocations,
  getSubCountiesForCounty,
  getGroupedTownsForSubCounty,
  normalizeCountyKey
} from '../../utils/kenyaLocations';
import { isProductOutOfStock } from '../../utils/stockValidator';
import { getFunnelSessionId, trackFunnelEvent } from '../../utils/funnelTracker';
import {
  updateCheckoutDetails,
  saveCheckoutDraft,
  getCheckoutDraft,
  createOrder,
  payOrder,
  claimOrderPayment,
  getOrderStatus
} from '../../api/api';

const LOCAL_DRAFT_STORAGE_KEY = 'rf_checkout_draft_v1';
const SESSION_PAY_STATE_KEY = 'rf_checkout_payment_state_v1';

const generateIdempotencyKey = (prefix = 'pay') => (
  globalThis.crypto?.randomUUID
    ? globalThis.crypto.randomUUID()
    : `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`
);

export const getOrCreateClickPayKey = (storage, orderId, forceNewClick = false) => {
  const keyName = `${SESSION_PAY_STATE_KEY}:${orderId}`;
  try {
    if (!forceNewClick && storage) {
      const existingRaw = storage.getItem(keyName);
      if (existingRaw) {
        const parsed = JSON.parse(existingRaw);
        if (parsed?.idempotencyKey && parsed?.orderId === orderId) {
          return parsed.idempotencyKey;
        }
      }
    }
    const freshKey = generateIdempotencyKey('pay');
    if (storage) {
      storage.setItem(keyName, JSON.stringify({
        orderId,
        idempotencyKey: freshKey,
        createdAt: Date.now()
      }));
    }
    return freshKey;
  } catch {
    return generateIdempotencyKey('pay');
  }
};

const normalizePhoneInput = (raw = '') => {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return '+254 ';
  if (digits.startsWith('2540')) return `+254 ${digits.slice(4, 13)}`;
  if (digits.startsWith('254')) return `+254 ${digits.slice(3, 12)}`;
  if (digits.startsWith('0')) return `+254 ${digits.slice(1, 10)}`;
  if (digits.startsWith('7') || digits.startsWith('1')) return `+254 ${digits.slice(0, 9)}`;
  return `+${digits.slice(0, 12)}`;
};

const isValidKenyanMobile = (value = '') => {
  const cleaned = String(value || '').replace(/\D/g, '');
  if (cleaned.startsWith('2540')) return /^254[17]\d{8}$/.test(`254${cleaned.slice(4)}`);
  if (cleaned.startsWith('0')) return /^254[17]\d{8}$/.test(`254${cleaned.slice(1)}`);
  if (cleaned.startsWith('7') || cleaned.startsWith('1')) return /^254[17]\d{8}$/.test(`254${cleaned}`);
  return /^254[17]\d{8}$/.test(cleaned);
};

const toCanonicalPhone = (value = '') => {
  let cleaned = String(value || '').replace(/\D/g, '');
  if (cleaned.startsWith('2540')) cleaned = `254${cleaned.slice(4)}`;
  else if (cleaned.startsWith('0')) cleaned = `254${cleaned.slice(1)}`;
  else if (cleaned.startsWith('7') || cleaned.startsWith('1')) cleaned = `254${cleaned}`;
  return cleaned;
};

function Checkout() {
  const {
    user,
    cart = [],
    clearCart,
    showNotification,
    authLoading,
    publicSettings
  } = useContext(AppContext);

  const navigate = useNavigate();

  // Initialize form from localStorage draft (phone, name, county, town, address only) or logged-in user
  const [form, setForm] = useState(() => {
    let saved = {};
    try {
      const raw = localStorage.getItem(LOCAL_DRAFT_STORAGE_KEY);
      if (raw) saved = JSON.parse(raw) || {};
    } catch { }

    const defaultName = saved.name ||
      (user ? `${user.firstName || ''} ${user.lastName || ''}`.trim() : '');
    const defaultPhone = saved.phone ||
      user?.wallet?.mpesaPhone ||
      user?.phone ||
      '+254 ';

    return {
      phone: normalizePhoneInput(defaultPhone),
      name: defaultName || '',
      county: saved.county || user?.shippingInfo?.county || '',
      subCounty: saved.subCounty || user?.shippingInfo?.subCounty || '',
      town: saved.town || user?.shippingInfo?.town || '',
      address: saved.address || user?.shippingInfo?.address || '',
      email: saved.email || user?.email || ''
    };
  });

  const [touched, setTouched] = useState({});

  // Promo code state (collapsed behind "Have a promo code?")
  const [showPromoInput, setShowPromoInput] = useState(false);
  const [promoCodeInput, setPromoCodeInput] = useState('');
  const [appliedPromoCode, setAppliedPromoCode] = useState('');
  const [promoFeedback, setPromoFeedback] = useState(null);

  // Server-computed totals state
  const localItemsTotal = useMemo(() => (
    cart.reduce((sum, item) => sum + ((Number(item.price) || 0) * (Number(item.quantity) || 1)), 0)
  ), [cart]);

  const [pricing, setPricing] = useState({
    itemsTotal: localItemsTotal,
    discount: 0,
    deliveryFee: null,
    total: null,
    freeDeliveryThreshold: null,
    priceChanged: false
  });
  const [calculatingTotals, setCalculatingTotals] = useState(false);
  const [pricingIssue, setPricingIssue] = useState(null);

  // Payment & order waiting state
  // 'idle' | 'submitting' | 'connection_lost' | 'waiting' | 'phone_busy' | 'unknown' | 'review' | 'failed' | 'succeeded'
  const [paymentState, setPaymentState] = useState('idle');
  const [paymentMessage, setPaymentMessage] = useState('');
  const [warningBanner, setWarningBanner] = useState(null);
  const [canRetryPayment, setCanRetryPayment] = useState(false);
  const [retryCountdownSec, setRetryCountdownSec] = useState(0);
  const [pollReconnecting, setPollReconnecting] = useState(false);
  const [businessDisplayName, setBusinessDisplayName] = useState(
    publicSettings?.payment?.tillName || publicSettings?.payment?.paybillName || 'Rerendet Farm'
  );

  const [activeOrder, setActiveOrder] = useState(() => {
    try {
      const raw = sessionStorage.getItem(SESSION_PAY_STATE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      // Discard stale payment sessions older than 12 minutes so reloads never trap the user
      if (!parsed?.orderId || (parsed.savedAt && Date.now() - Number(parsed.savedAt) > 12 * 60 * 1000)) {
        sessionStorage.removeItem(SESSION_PAY_STATE_KEY);
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  });

  // Manual claim fallback state ("I've paid but it isn't confirmed")
  const [paymentMethodChoice, setPaymentMethodChoice] = useState('stk'); // 'stk' | 'dtb_paybill'
  const [dtbCode, setDtbCode] = useState('');
  const [submittingDtbCode, setSubmittingDtbCode] = useState(false);
  const [dtbFeedback, setDtbFeedback] = useState(null);
  const [copiedDtbField, setCopiedDtbField] = useState(null);
  const [showClaimForm, setShowClaimForm] = useState(false);
  const [showPaybillInstructions, setShowPaybillInstructions] = useState(false);
  const [copiedOrderNumber, setCopiedOrderNumber] = useState(false);
  const [claimOrderNumber, setClaimOrderNumber] = useState('');
  const [claimMpesaCode, setClaimMpesaCode] = useState('');
  const [submittingClaim, setSubmittingClaim] = useState(false);
  const [claimSubmitted, setClaimSubmitted] = useState(false);
  const [claimFeedback, setClaimFeedback] = useState(null);

  const orderIdempotencyKeyRef = useRef(null);
  const pollTimerRef = useRef(null);
  const retryNetworkTimeoutRef = useRef(null);
  const countdownTimerRef = useRef(null);
  const draftDebounceRef = useRef(null);
  const detailsCompletedTrackedRef = useRef(false);

  const refundSummary = publicSettings?.policies?.refundSummary || publicSettings?.store?.refundSummary || '';
  const [showRefundModal, setShowRefundModal] = useState(false);
  const [kenyaLocations, setKenyaLocations] = useState(KENYA_LOCATIONS);
  const [kenyaHierarchy, setKenyaHierarchy] = useState({});

  useEffect(() => {
    let mounted = true;
    fetchKenyaLocations().then(({ locations, hierarchy }) => {
      if (!mounted) return;
      if (locations && Object.keys(locations).length > 0) {
        setKenyaLocations(locations);
      }
      if (hierarchy && Object.keys(hierarchy).length > 0) {
        setKenyaHierarchy(hierarchy);
      }
    });
    return () => { mounted = false; };
  }, []);

  const kenyanCounties = useMemo(
    () => Object.keys(kenyaLocations).sort(),
    [kenyaLocations]
  );

  // County pricing map directly from Admin Dashboard (Settings -> countyShipping)
  const countyPriceMap = useMemo(() => {
    const map = {};
    if (Array.isArray(publicSettings?.payment?.countyShipping)) {
      publicSettings.payment.countyShipping.forEach((item) => {
        if (item?.county && typeof item.price === 'number') {
          map[normalizeCountyKey(item.county)] = item.price;
        }
      });
    }
    return map;
  }, [publicSettings?.payment?.countyShipping]);

  const persistActiveOrderSession = useCallback((orderObj) => {
    const withTimestamp = orderObj ? { ...orderObj, savedAt: orderObj.savedAt || Date.now() } : null;
    setActiveOrder(withTimestamp);
    try {
      if (withTimestamp) {
        sessionStorage.setItem(SESSION_PAY_STATE_KEY, JSON.stringify(withTimestamp));
        setClaimOrderNumber(withTimestamp.orderNumber || '');
      } else {
        sessionStorage.removeItem(SESSION_PAY_STATE_KEY);
      }
    } catch { }
  }, []);

  // Countdown timer for PHONE_BUSY or safe retry window
  useEffect(() => {
    if (retryCountdownSec <= 0) return undefined;
    countdownTimerRef.current = setInterval(() => {
      setRetryCountdownSec((prev) => {
        if (prev <= 1) {
          clearInterval(countdownTimerRef.current);
          setCanRetryPayment(true);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(countdownTimerRef.current);
  }, [retryCountdownSec]);

  // Fire checkout_started on mount
  useEffect(() => {
    trackFunnelEvent('checkout_started');
    return () => {
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
      if (retryNetworkTimeoutRef.current) clearTimeout(retryNetworkTimeoutRef.current);
      if (countdownTimerRef.current) clearInterval(countdownTimerRef.current);
      if (draftDebounceRef.current) clearTimeout(draftDebounceRef.current);
    };
  }, []);

  // Pre-fill from logged-in user if fields are still empty when user loads
  useEffect(() => {
    if (!user) return;
    setForm((prev) => ({
      ...prev,
      phone: (!prev.phone || prev.phone.trim() === '+254') && (user.wallet?.mpesaPhone || user.phone)
        ? normalizePhoneInput(user.wallet?.mpesaPhone || user.phone)
        : prev.phone,
      name: prev.name || `${user.firstName || ''} ${user.lastName || ''}`.trim(),
      county: prev.county || user.shippingInfo?.county || '',
      subCounty: prev.subCounty || user.shippingInfo?.subCounty || '',
      town: prev.town || user.shippingInfo?.town || '',
      address: prev.address || user.shippingInfo?.address || '',
      email: prev.email || user.email || ''
    }));
  }, [user]);

  // Restore server-side CheckoutDraft if localStorage had nothing
  useEffect(() => {
    let active = true;
    getCheckoutDraft()
      .then((res) => {
        if (!active || !res?.data?.data) return;
        const serverDraft = res.data.data;
        setForm((prev) => ({
          ...prev,
          phone: (!prev.phone || prev.phone.trim() === '+254') && serverDraft.phone
            ? normalizePhoneInput(serverDraft.phone)
            : prev.phone,
          name: prev.name || serverDraft.name || '',
          email: prev.email || serverDraft.email || '',
          county: prev.county || serverDraft.county || '',
          subCounty: prev.subCounty || serverDraft.subCounty || '',
          town: prev.town || serverDraft.town || '',
          address: prev.address || serverDraft.address || ''
        }));
      })
      .catch(() => { });
    return () => { active = false; };
  }, []);

  // Persist phone, name, email, county, subCounty, town, address in localStorage
  useEffect(() => {
    try {
      localStorage.setItem(
        LOCAL_DRAFT_STORAGE_KEY,
        JSON.stringify({
          phone: form.phone,
          name: form.name,
          email: form.email,
          county: form.county,
          subCounty: form.subCounty,
          town: form.town,
          address: form.address
        })
      );
    } catch { }
  }, [form.phone, form.name, form.email, form.county, form.subCounty, form.town, form.address]);

  // Available sub-counties for selected county
  const availableSubCounties = useMemo(() => (
    getSubCountiesForCounty(kenyaHierarchy, form.county)
  ), [kenyaHierarchy, form.county]);

  // Available towns grouped cleanly: active sub-county towns/areas first, then remaining county towns
  const { primaryTowns, otherCountyTowns } = useMemo(() => {
    if (!form.county) return { primaryTowns: [], otherCountyTowns: [] };
    if (availableSubCounties.length > 0 && !form.subCounty) {
      return { primaryTowns: [], otherCountyTowns: [] };
    }
    const grouped = getGroupedTownsForSubCounty(kenyaHierarchy, kenyaLocations, form.county, form.subCounty);
    if (grouped.primaryTowns.length === 0 && grouped.otherCountyTowns.length === 0) {
      return { primaryTowns: [`${form.county} Town`], otherCountyTowns: [] };
    }
    return grouped;
  }, [form.county, form.subCounty, availableSubCounties.length, kenyaHierarchy, kenyaLocations]);

  // Inline field validation (Specific location/address is optional)
  const fieldErrors = useMemo(() => {
    const errs = {};
    if (!isValidKenyanMobile(form.phone)) {
      errs.phone = 'Enter a valid Safaricom M-Pesa number (e.g. +254 712 345 678).';
    }
    if (!form.name || form.name.trim().length < 2) {
      errs.name = 'Enter your full name.';
    }
    if (!form.county) {
      errs.county = 'Choose your delivery county.';
    }
    if (form.county && availableSubCounties.length > 0 && !form.subCounty) {
      errs.subCounty = 'Choose your sub-county.';
    }
    if (!form.town) {
      errs.town = 'Choose your town.';
    }
    if (!form.email || !form.email.trim()) {
      errs.email = 'Enter your email address to receive your receipt and tracking link.';
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) {
      errs.email = 'Enter a valid email address (e.g. name@example.com).';
    }
    return errs;
  }, [form, availableSubCounties.length]);

  const isFormValid = Object.keys(fieldErrors).length === 0 && cart.length > 0 && !pricingIssue;

  useEffect(() => {
    if (isFormValid && !detailsCompletedTrackedRef.current) {
      detailsCompletedTrackedRef.current = true;
      trackFunnelEvent('details_completed');
    }
  }, [isFormValid]);

  const triggerSaveDraft = useCallback((nextForm = form) => {
    if (!isValidKenyanMobile(nextForm.phone)) return;
    if (draftDebounceRef.current) clearTimeout(draftDebounceRef.current);
    draftDebounceRef.current = setTimeout(() => {
      saveCheckoutDraft({
        phone: toCanonicalPhone(nextForm.phone),
        name: nextForm.name.trim(),
        email: nextForm.email ? nextForm.email.trim() : undefined,
        county: nextForm.county,
        subCounty: nextForm.subCounty,
        town: nextForm.town,
        address: nextForm.address.trim(),
        contactConsent: false
      }).catch(() => { });
    }, 350);
  }, [form]);

  const refreshServerTotals = useCallback(async (overridePromo = appliedPromoCode) => {
    if (!cart || cart.length === 0) return;
    setCalculatingTotals(true);
    setPricingIssue(null);

    try {
      const res = await updateCheckoutDetails({
        phone: isValidKenyanMobile(form.phone) ? toCanonicalPhone(form.phone) : '',
        name: form.name,
        county: form.county,
        subCounty: form.subCounty,
        town: form.town,
        address: form.address,
        email: form.email,
        promoCode: overridePromo,
        clientDisplayedTotal: pricing.total ?? localItemsTotal,
        items: cart.map((item) => ({
          productId: item.productId || item._id || item.id,
          qty: Number(item.quantity) || 1,
          size: item.size,
          grind: item.grind,
          unitPrice: Number(item.price) || 0
        }))
      });

      const data = res?.data || {};
      setPricing({
        itemsTotal: data.itemsTotal ?? localItemsTotal,
        discount: data.discount ?? 0,
        deliveryFee: data.deliveryFee ?? null,
        total: data.total ?? null,
        freeDeliveryThreshold: data.freeDeliveryThreshold ?? null,
        priceChanged: Boolean(data.priceChanged)
      });

      if (overridePromo) {
        setPromoFeedback({
          valid: Boolean(data.promoCode),
          message: data.promoMessage || (data.promoCode ? `Promo ${data.promoCode} applied.` : 'Promo code is invalid.')
        });
      }
    } catch (err) {
      const resp = err?.response?.data;
      setPricingIssue({
        code: resp?.code || 'PRICING_ERROR',
        message: resp?.message || 'Unable to verify cart pricing right now.',
        details: resp?.details || {}
      });
    } finally {
      setCalculatingTotals(false);
    }
  }, [cart, form.county, form.subCounty, form.town, form.phone, form.name, form.address, form.email, appliedPromoCode, localItemsTotal, pricing.total]);

  useEffect(() => {
    refreshServerTotals(appliedPromoCode);
  }, [cart, form.county, form.subCounty, form.town, appliedPromoCode]); // eslint-disable-line react-hooks/exhaustive-deps

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  // Apply server status payload to UI state (Never turns poll errors into "failed")
  const applyOrderStatusPayload = useCallback((data, orderObj) => {
    setPollReconnecting(false);
    if (data.businessDisplayName) {
      setBusinessDisplayName(data.businessDisplayName);
    }
    if (data.manualClaimSubmitted) {
      setClaimSubmitted(true);
    }

    const orderStat = String(data.status || data.orderStatus || '').toLowerCase();
    const payStat = String(data.paymentStatus || '').toLowerCase();
    const attemptStat = String(data.attemptStatus || data.status || '').toUpperCase();
    const uiState = String(data.uiState || '').toLowerCase();

    if (orderStat === 'paid' || payStat === 'paid' || attemptStat === 'SUCCESS' || uiState === 'succeeded') {
      stopPolling();
      setPaymentState('succeeded');
      setPaymentMessage('Payment confirmed! Redirecting to your confirmation...');
      try {
        localStorage.removeItem(LOCAL_DRAFT_STORAGE_KEY);
        sessionStorage.removeItem(SESSION_PAY_STATE_KEY);
      } catch { }
      clearCart();
      const targetId = orderObj?.orderNumber || orderObj?.orderId || data?.orderNumber || data?.orderId;
      const targetUrl = orderObj?.accessToken
        ? `/track-order/${targetId}?token=${encodeURIComponent(orderObj.accessToken)}&new=true`
        : `/track-order/${targetId}?new=true`;
      setTimeout(() => {
        navigate(targetUrl, { state: { ...(orderObj || data), fromCheckout: true } });
      }, 600);
      return true;
    }

    // Expired, cancelled, refunded, or idle order: clear stale session and return cleanly to checkout
    if (
      orderStat === 'cancelled' ||
      payStat === 'expired' ||
      payStat === 'refunded' ||
      uiState === 'expired' ||
      uiState === 'refunded' ||
      uiState === 'idle'
    ) {
      stopPolling();
      persistActiveOrderSession(null);
      setPaymentState('idle');
      setPaymentMessage('');
      setWarningBanner(null);
      return true;
    }

    // Confirmed terminal failure from M-Pesa or admin
    if (
      payStat === 'failed' ||
      attemptStat === 'FAILED' ||
      attemptStat === 'CANCELLED' ||
      uiState === 'failed'
    ) {
      stopPolling();
      setPaymentState('failed');
      setCanRetryPayment(true);
      setRetryCountdownSec(0);
      setWarningBanner(null);
      setPaymentMessage(data.message || 'M-Pesa payment was cancelled or declined. You can try again below.');
      return true;
    }

    // Review state (after 10m unconfirmed timeout or manual claim)
    if (uiState === 'review' || data.isReviewRequired) {
      stopPolling();
      setPaymentState('review');
      setCanRetryPayment(false);
      setWarningBanner(data.warningMessage || "If you received an M-Pesa confirmation SMS, don't pay again.");
      setPaymentMessage(
        data.message ||
        `We are verifying your payment for Order #${orderObj?.orderNumber || data.orderNumber}. Please contact our support team if you need assistance.`
      );
      return true;
    }

    // Unknown outcome state (respects STK_RETRY_SAFE_WINDOW_MS)
    if (uiState === 'unknown' || data.isUnknownOutcome || attemptStat === 'RECONCILIATION_REQUIRED' || attemptStat === 'UNKNOWN') {
      setPaymentState('unknown');
      const allowRetry = Boolean(data.canRetry);
      setCanRetryPayment(allowRetry);
      if (!allowRetry && data.retryAfterSeconds > 0) {
        setRetryCountdownSec(data.retryAfterSeconds);
      }
      setWarningBanner(
        allowRetry
          ? (data.warningMessage || "If you received an M-Pesa confirmation SMS, don't pay again.")
          : null
      );
      setPaymentMessage(
        data.message ||
        'We have not received final confirmation from M-Pesa yet. Checking status automatically...'
      );
      return false;
    }

    if (attemptStat === 'PENDING' || attemptStat === 'INITIATING' || uiState === 'waiting') {
      setPaymentState('waiting');
      setCanRetryPayment(false);
      return false;
    }

    return false;
  }, [clearCart, navigate, persistActiveOrderSession, stopPolling]);

  const pollStatusOnce = useCallback(async (orderObj) => {
    if (!orderObj?.orderId) return true;
    try {
      const res = await getOrderStatus(
        orderObj.orderId,
        orderObj.accessToken ? { token: orderObj.accessToken } : {}
      );
      if (res?.data) {
        return Boolean(applyOrderStatusPayload(res.data, orderObj));
      }
      return false;
    } catch (err) {
      // If order not found (404), order session does not exist on server.
      // Stop polling and clear stale session so UI does not loop endlessly.
      if (err?.response?.status === 404) {
        stopPolling();
        persistActiveOrderSession(null);
        setPaymentState('idle');
        setPollReconnecting(false);
        return true;
      }
      // Principle: A failed poll NEVER marks the payment as failed.
      // Keep the last known modal state and show a reconnecting banner.
      if (!err?.response || err.response.status >= 500) {
        setPollReconnecting(true);
      }
      return false;
    }
  }, [applyOrderStatusPayload, persistActiveOrderSession, stopPolling]);

  const startOrderPolling = useCallback((orderObj) => {
    stopPolling();
    pollTimerRef.current = setInterval(() => {
      pollStatusOnce(orderObj);
    }, 3500);
  }, [pollStatusOnce, stopPolling]);

  // Restore state from GET /orders/:id/status on reload or mount if an active order exists in sessionStorage
  useEffect(() => {
    if (!activeOrder?.orderId) return;
    setClaimOrderNumber(activeOrder.orderNumber || '');
    getOrderStatus(
      activeOrder.orderId,
      activeOrder.accessToken ? { token: activeOrder.accessToken } : {}
    )
      .then((res) => {
        const data = res?.data;
        if (!data) return;
        const uiState = String(data.uiState || '').toLowerCase();
        const payStat = String(data.paymentStatus || '').toLowerCase();
        const orderStat = String(data.status || data.orderStatus || '').toLowerCase();
        // Never restore a stale failed/cancelled/expired/idle session on fresh page load
        if (
          ['failed', 'expired', 'refunded', 'idle'].includes(uiState) ||
          ['failed', 'expired', 'refunded'].includes(payStat) ||
          orderStat === 'cancelled'
        ) {
          persistActiveOrderSession(null);
          orderIdempotencyKeyRef.current = null;
          setPaymentState('idle');
          return;
        }
        const isTerminal = Boolean(applyOrderStatusPayload(data, activeOrder));
        if (!isTerminal) {
          startOrderPolling(activeOrder);
        }
      })
      .catch((err) => {
        if (err?.response?.status === 404 || err?.response?.status === 410) {
          persistActiveOrderSession(null);
          orderIdempotencyKeyRef.current = null;
          setPaymentState('idle');
        }
      });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Resume polling immediately on browser's online event
  useEffect(() => {
    const handleOnline = () => {
      setPollReconnecting(false);
      if (activeOrder?.orderId) {
        pollStatusOnce(activeOrder);
        startOrderPolling(activeOrder);
      }
    };
    const handleOffline = () => {
      if (paymentState !== 'idle' && paymentState !== 'succeeded') {
        setPollReconnecting(true);
      }
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [activeOrder, paymentState, pollStatusOnce, startOrderPolling]);

  // Execute pay request with automatic network-level retry reusing the same Idempotency-Key
  const executePayRequestWithBackoff = useCallback(async (orderObj, idempotencyKey, attemptIndex = 0) => {
    const backoffDelaysMs = [1500, 3500, 7000];
    try {
      const payRes = await payOrder(
        orderObj.orderId,
        {
          phoneNumber: toCanonicalPhone(form.phone),
          sessionId: getFunnelSessionId(),
          token: orderObj.accessToken
        },
        {
          headers: {
            'Idempotency-Key': idempotencyKey,
            ...(orderObj.accessToken ? { 'X-Order-Access-Token': orderObj.accessToken } : {})
          }
        }
      );

      setPollReconnecting(false);
      const payData = payRes?.data || {};
      if (payData.businessDisplayName) {
        setBusinessDisplayName(payData.businessDisplayName);
      }

      const terminalHandled = applyOrderStatusPayload(payData, orderObj);
      if (!terminalHandled) {
        setPaymentState(payData.isUnknownOutcome ? 'unknown' : 'waiting');
        startOrderPolling(orderObj);
      }
    } catch (err) {
      const resp = err?.response?.data;
      const status = err?.response?.status;

      // 0. Order not found on server (404)
      if (status === 404) {
        stopPolling();
        persistActiveOrderSession(null);
        setPaymentState('idle');
        setCanRetryPayment(false);
        setPollReconnecting(false);
        showNotification?.('Previous order was not found. Please review and place your order again.', 'warning');
        return;
      }

      // 1. Network loss / no response: NEVER show failed or Pay button; reuse same key with backoff
      if (!err?.response) {
        setPaymentState('connection_lost');
        setPollReconnecting(true);
        setCanRetryPayment(false);
        setPaymentMessage('Connection problem. Your payment may still be processing. Reconnecting...');
        if (attemptIndex === 0) {
          trackFunnelEvent('payment_connection_lost');
        }

        if (attemptIndex < backoffDelaysMs.length) {
          retryNetworkTimeoutRef.current = setTimeout(() => {
            executePayRequestWithBackoff(orderObj, idempotencyKey, attemptIndex + 1);
          }, backoffDelaysMs[attemptIndex]);
        } else {
          // Switch to status polling using GET /orders/:id/status so we recover as soon as network returns
          startOrderPolling(orderObj);
        }
        return;
      }

      // 2. PHONE_BUSY (409): cross-order phone guard or Daraja 500.001.1001 subscriber lock
      if (status === 409 && resp?.code === 'PHONE_BUSY') {
        stopPolling();
        const waitSec = Number(resp.retryAfterSeconds) || 30;
        setPaymentState('phone_busy');
        setCanRetryPayment(false);
        setRetryCountdownSec(waitSec);
        setPaymentMessage(
          'Your phone has another M-Pesa request in progress. Finish or cancel it, then tap Try again.'
        );
        return;
      }

      // 3. Uncertain 202 or 5xx gateway error: treat as unknown outcome, never as failed
      if (status === 202 || (status >= 500 && resp?.isUnknownOutcome)) {
        applyOrderStatusPayload(resp || { uiState: 'unknown', isUnknownOutcome: true }, orderObj);
        startOrderPolling(orderObj);
        return;
      }

      // 4. Order permanently unpayable / max attempts reached / expired: clear dead order session so retry creates a fresh order
      if (
        status === 410 ||
        (status === 429 && resp?.code !== 'PHONE_RATE_LIMIT') ||
        (status === 409 && resp?.code !== 'PHONE_BUSY' && resp?.code !== 'PAYMENT_LOCKED')
      ) {
        stopPolling();
        persistActiveOrderSession(null);
        orderIdempotencyKeyRef.current = null;
        setPaymentState('failed');
        setCanRetryPayment(true);
        setRetryCountdownSec(0);
        setPaymentMessage(
          status === 429
            ? 'Too many M-Pesa attempts on the previous order. Tap below to start a fresh payment.'
            : (resp?.message || 'Previous payment session expired. Tap below to start a fresh payment.')
        );
        return;
      }

      // 5. Confirmed initiation rejection where no push was sent
      stopPolling();
      setPaymentState('failed');
      setCanRetryPayment(true);
      setRetryCountdownSec(0);
      setPaymentMessage(resp?.message || 'M-Pesa could not start the payment. You can safely retry.');
    }
  }, [applyOrderStatusPayload, form.phone, startOrderPolling, stopPolling]);

  const initiatePaymentForOrder = async (orderObj, { isNewClick = true } = {}) => {
    if (retryNetworkTimeoutRef.current) clearTimeout(retryNetworkTimeoutRef.current);
    setPaymentState('waiting');
    setPollReconnecting(false);
    setWarningBanner(null);
    setPaymentMessage(`Check your phone (${form.phone.trim()}) for the M-Pesa PIN prompt...`);

    const idempotencyKey = getOrCreateClickPayKey(
      typeof window !== 'undefined' ? window.sessionStorage : null,
      orderObj.orderId,
      isNewClick
    );

    await executePayRequestWithBackoff(orderObj, idempotencyKey, 0);
  };

  const handleFieldChange = (field, value) => {
    if (paymentState === 'idle') {
      orderIdempotencyKeyRef.current = null;
    }

    setForm((prev) => {
      const next = { ...prev, [field]: value };
      if (field === 'county') {
        next.subCounty = '';
        next.town = '';
      } else if (field === 'subCounty') {
        next.town = '';
      }
      return next;
    });
  };

  const handleFieldBlur = (field) => {
    setTouched((prev) => ({ ...prev, [field]: true }));
    triggerSaveDraft(form);
  };

  const handleApplyPromo = (e) => {
    e?.preventDefault();
    const clean = promoCodeInput.trim().toUpperCase();
    if (!clean) {
      setAppliedPromoCode('');
      setPromoFeedback(null);
      return;
    }
    setAppliedPromoCode(clean);
  };

  const createOrderWithMethod = async (method = 'mpesa') => {
    if (!orderIdempotencyKeyRef.current) {
      orderIdempotencyKeyRef.current = generateIdempotencyKey('order');
    }

    const orderRes = await createOrder(
      {
        contact: {
          name: form.name.trim(),
          phone: toCanonicalPhone(form.phone),
          ...(form.email.trim() ? { email: form.email.trim() } : {})
        },
        shipping: {
          county: form.county,
          ...(form.subCounty ? { subCounty: form.subCounty } : {}),
          town: form.town,
          address: form.address.trim()
        },
        promoCode: appliedPromoCode || undefined,
        paymentMethod: method,
        clientDisplayedTotal: pricing.total,
        items: cart.map((item) => ({
          productId: item.productId || item._id || item.id,
          qty: Number(item.quantity) || 1,
          size: item.size,
          grind: item.grind
        }))
      },
      {
        headers: {
          'Idempotency-Key': orderIdempotencyKeyRef.current
        }
      }
    );

    const data = orderRes?.data || {};
    const created = {
      orderId: data.orderId || data.data?._id,
      orderNumber: data.orderNumber || data.data?.orderNumber,
      accessToken: data.accessToken || data.data?.accessToken,
      total: data.total ?? data.data?.total
    };

    persistActiveOrderSession(created);
    return created;
  };

  const handlePayWithMpesa = async (e, forcedMethod = null) => {
    e?.preventDefault();
    const effectiveMethod = forcedMethod || paymentMethodChoice;

    setTouched({
      phone: true,
      name: true,
      county: true,
      subCounty: true,
      town: true,
      email: true
    });

    if (!isFormValid) {
      showNotification?.('Please complete the highlighted delivery fields.', 'error');
      return;
    }

    // If DTB Paybill selected: create order and transition directly to DTB code entry
    if (effectiveMethod === 'dtb_paybill') {
      try {
        setPaymentState('submitting');
        setPaymentMessage('Reserving your coffee & generating DTB Paybill reference...');
        const orderObj = await createOrderWithMethod('paybill');
        setPaymentState('dtb_paybill');
        setPaymentMessage(`Please transfer KES ${(orderObj.total ?? pricing.total)?.toLocaleString()} to DTB Paybill 516600, then enter your confirmation code below.`);
      } catch (err) {
        setPaymentState('idle');
        const resp = err?.response?.data;
        showNotification?.(resp?.message || 'Could not place order. Please review your details.', 'error');
      }
      return;
    }

    // M-Pesa STK Push flow
    if (activeOrder?.orderId) {
      await initiatePaymentForOrder(activeOrder, { isNewClick: true });
      return;
    }

    setPaymentState('submitting');
    setPaymentMessage('Reserving your coffee & preparing M-Pesa prompt...');

    try {
      const created = await createOrderWithMethod('mpesa');
      await initiatePaymentForOrder(created, { isNewClick: true });
    } catch (err) {
      if (!err?.response) {
        setPaymentState('connection_lost');
        setPollReconnecting(true);
        setPaymentMessage('Connection problem. Your payment may still be processing. Reconnecting...');
        trackFunnelEvent('payment_connection_lost');
        return;
      }

      const resp = err?.response?.data;
      setPaymentState('idle');
      if (resp?.code === 'INSUFFICIENT_STOCK' || resp?.code === 'PRODUCT_UNAVAILABLE' || resp?.code === 'NO_DELIVERY_ZONE') {
        setPricingIssue({
          code: resp.code,
          message: resp.message,
          details: resp.details || {}
        });
      }
      showNotification?.(resp?.message || 'Could not place order. Please review your details.', 'error');
    }
  };

  const handleReportOrClaimDtbCode = async (e) => {
    e?.preventDefault();
    const cleanCode = (dtbCode || claimMpesaCode || '').trim().toUpperCase();
    if (!cleanCode) {
      setDtbFeedback({ error: true, message: 'Enter your M-Pesa transaction code (e.g. QKH7123456).' });
      return;
    }

    setSubmittingDtbCode(true);
    setDtbFeedback(null);

    try {
      let targetOrder = activeOrder;
      if (!targetOrder?.orderId) {
        targetOrder = await createOrderWithMethod('paybill');
      }

      if (!targetOrder?.orderId) {
        throw new Error('Order could not be initialized. Please check your delivery details.');
      }

      const res = await claimOrderPayment(
        targetOrder.orderId,
        {
          orderNumber: targetOrder.orderNumber,
          mpesaCode: cleanCode,
          sessionId: getFunnelSessionId(),
          token: targetOrder.accessToken,
          notes: 'Customer transferred via Diamond Trust Bank (DTB) Paybill 516600 (Acc: 934558)'
        },
        {
          headers: targetOrder.accessToken ? { 'X-Order-Access-Token': targetOrder.accessToken } : {}
        }
      );

      stopPolling();
      clearCart();
      try {
        localStorage.removeItem(LOCAL_DRAFT_STORAGE_KEY);
        sessionStorage.removeItem(SESSION_PAY_STATE_KEY);
      } catch { }

      setPaymentState('review');
      setPaymentMessage(`✓ Code ${cleanCode} submitted! Our finance team is verifying it against DTB statements.`);
      setClaimSubmitted(true);
      setDtbFeedback({
        error: false,
        message: res?.data?.message || 'M-Pesa code submitted for DTB bank verification.'
      });
      showNotification?.('Payment code submitted for verification! Your order is reserved.', 'success');

      // Seamlessly navigate to live Order Tracking page
      const targetId = targetOrder.orderNumber || targetOrder.orderId;
      const targetUrl = targetOrder.accessToken
        ? `/track-order/${targetId}?token=${encodeURIComponent(targetOrder.accessToken)}&new=true`
        : `/track-order/${targetId}?new=true`;
      setTimeout(() => {
        navigate(targetUrl, { state: { ...targetOrder, paymentStatus: 'payment_reported', mpesaCode: cleanCode, fromCheckout: true } });
      }, 900);
    } catch (err) {
      setDtbFeedback({
        error: true,
        message: err?.response?.data?.message || 'Could not submit code. Please check and try again.'
      });
    } finally {
      setSubmittingDtbCode(false);
    }
  };

  const copyToClipboard = (text, fieldName) => {
    if (!text) return;
    try {
      navigator.clipboard.writeText(text);
      setCopiedDtbField(fieldName);
      setTimeout(() => setCopiedDtbField(null), 2000);
    } catch {
      // ignore
    }
  };

  const switchToDtbPaybill = () => {
    setPaymentMethodChoice('dtb_paybill');
    if (activeOrder?.orderId) {
      setPaymentState('dtb_paybill');
      setPaymentMessage(`Please transfer KES ${(activeOrder.total ?? pricing.total)?.toLocaleString()} to DTB Paybill 516600, then enter your confirmation code below.`);
    } else {
      setPaymentState('idle');
    }
  };

  const handleCancelPayment = useCallback(() => {
    stopPolling();
    if (retryNetworkTimeoutRef.current) clearTimeout(retryNetworkTimeoutRef.current);
    persistActiveOrderSession(null);
    orderIdempotencyKeyRef.current = null;
    setPaymentState('idle');
    setPaymentMessage('');
    setWarningBanner(null);
    setClaimFeedback(null);
    setShowClaimForm(false);
    setClaimMpesaCode('');
    setPollReconnecting(false);
  }, [persistActiveOrderSession, stopPolling]);

  const switchToStk = () => {
    setPaymentMethodChoice('stk');
    setPaymentMessage('');
    setPaymentState('idle');
  };

  const renderDtbPaybillCard = () => {
    const amountVal = activeOrder?.total ?? pricing.total ?? localItemsTotal;
    const orderNum = activeOrder?.orderNumber;

    return (
      <div
        className="chk-dtb-paybill-card"
        style={{
          background: '#F8FAFC',
          border: '1px solid #CBD5E1',
          borderRadius: '12px',
          padding: '1rem',
          marginTop: '0.6rem',
          textAlign: 'left'
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.75rem' }}>
          <span style={{ fontSize: '1.1rem' }}>🏦</span>
          <div>
            <div style={{ fontWeight: 800, fontSize: '0.88rem', color: '#0F172A' }}>
              Diamond Trust Bank (DTB) Paybill
            </div>
            <div style={{ fontSize: '0.74rem', color: '#64748B' }}>
              Manual M-Pesa Paybill transfer (not an automated SIM prompt)
            </div>
          </div>
        </div>

        {/* DTB Paybill Instruction Details */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
            gap: '0.5rem',
            background: '#FFFFFF',
            padding: '0.75rem',
            borderRadius: '8px',
            border: '1px solid #E2E8F0',
            marginBottom: '0.75rem'
          }}
        >
          <div>
            <div style={{ fontSize: '0.68rem', color: '#64748B', textTransform: 'uppercase', fontWeight: 700 }}>
              Paybill No.
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', marginTop: '2px' }}>
              <span style={{ fontFamily: 'monospace', fontWeight: 800, fontSize: '0.95rem', color: '#0F172A' }}>
                516600
              </span>
              <button
                type="button"
                onClick={() => copyToClipboard('516600', 'paybill')}
                style={{
                  border: 'none',
                  background: copiedDtbField === 'paybill' ? '#DCFCE7' : '#F1F5F9',
                  color: copiedDtbField === 'paybill' ? '#166534' : '#475569',
                  padding: '2px 6px',
                  borderRadius: '4px',
                  fontSize: '0.68rem',
                  cursor: 'pointer'
                }}
              >
                {copiedDtbField === 'paybill' ? 'Copied' : 'Copy'}
              </button>
            </div>
            <div style={{ fontSize: '0.66rem', color: '#94A3B8' }}>Diamond Trust Bank</div>
          </div>

          <div>
            <div style={{ fontSize: '0.68rem', color: '#64748B', textTransform: 'uppercase', fontWeight: 700 }}>
              Account No.
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', marginTop: '2px' }}>
              <span style={{ fontFamily: 'monospace', fontWeight: 800, fontSize: '0.95rem', color: '#0F172A' }}>
                934558
              </span>
              <button
                type="button"
                onClick={() => copyToClipboard('934558', 'account')}
                style={{
                  border: 'none',
                  background: copiedDtbField === 'account' ? '#DCFCE7' : '#F1F5F9',
                  color: copiedDtbField === 'account' ? '#166534' : '#475569',
                  padding: '2px 6px',
                  borderRadius: '4px',
                  fontSize: '0.68rem',
                  cursor: 'pointer'
                }}
              >
                {copiedDtbField === 'account' ? 'Copied' : 'Copy'}
              </button>
            </div>
            <div style={{ fontSize: '0.66rem', color: '#94A3B8' }}>Rerendet Farm DTB</div>
          </div>

          {orderNum && (
            <div>
              <div style={{ fontSize: '0.68rem', color: '#64748B', textTransform: 'uppercase', fontWeight: 700 }}>
                Reference / Remarks
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', marginTop: '2px' }}>
                <span style={{ fontFamily: 'monospace', fontWeight: 800, fontSize: '0.86rem', color: '#0F172A' }}>
                  {orderNum}
                </span>
                <button
                  type="button"
                  onClick={() => copyToClipboard(orderNum, 'ref')}
                  style={{
                    border: 'none',
                    background: copiedDtbField === 'ref' ? '#DCFCE7' : '#F1F5F9',
                    color: copiedDtbField === 'ref' ? '#166534' : '#475569',
                    padding: '2px 6px',
                    borderRadius: '4px',
                    fontSize: '0.68rem',
                    cursor: 'pointer'
                  }}
                >
                  {copiedDtbField === 'ref' ? 'Copied' : 'Copy'}
                </button>
              </div>
              <div style={{ fontSize: '0.66rem', color: '#94A3B8' }}>Order Number</div>
            </div>
          )}

          <div>
            <div style={{ fontSize: '0.68rem', color: '#64748B', textTransform: 'uppercase', fontWeight: 700 }}>
              Amount
            </div>
            <div style={{ fontFamily: 'monospace', fontWeight: 800, fontSize: '0.95rem', color: '#0F172A', marginTop: '2px' }}>
              KES {Number(amountVal || 0).toLocaleString()}
            </div>
          </div>
        </div>

        {/* Code Entry Input Box */}
        <div style={{ marginTop: '0.6rem' }}>
          <label
            htmlFor="chk-dtb-mpesa-code"
            style={{ display: 'block', fontSize: '0.78rem', fontWeight: 700, color: '#1E293B', marginBottom: '0.3rem' }}
          >
            Enter M-Pesa Confirmation Code:
          </label>
          <div style={{ display: 'flex', gap: '0.5rem' }}>
            <input
              id="chk-dtb-mpesa-code"
              type="text"
              className="chk-dtb-code-input"
              value={dtbCode}
              onChange={(e) => setDtbCode(e.target.value.toUpperCase())}
              placeholder="e.g. QKH7123456"
              maxLength={15}
              style={{
                flex: 1,
                padding: '0.65rem 0.85rem',
                border: '1px solid #CBD5E1',
                borderRadius: '8px',
                fontFamily: 'monospace',
                fontSize: '0.95rem',
                fontWeight: 700,
                textTransform: 'uppercase',
                background: '#FFFFFF',
                color: '#0F172A',
                caretColor: '#0F172A',
                letterSpacing: '1px'
              }}
            />
            <button
              type="button"
              disabled={submittingDtbCode || !dtbCode.trim()}
              onClick={handleReportOrClaimDtbCode}
              style={{
                padding: '0 1.1rem',
                background: '#D97706',
                color: '#FFFFFF',
                border: 'none',
                borderRadius: '8px',
                fontWeight: 700,
                fontSize: '0.84rem',
                cursor: submittingDtbCode || !dtbCode.trim() ? 'not-allowed' : 'pointer',
                opacity: submittingDtbCode || !dtbCode.trim() ? 0.6 : 1,
                whiteSpace: 'nowrap'
              }}
            >
              {submittingDtbCode ? 'Submitting...' : 'Submit Code'}
            </button>
          </div>

          {dtbFeedback && (
            <div
              style={{
                marginTop: '0.45rem',
                fontSize: '0.76rem',
                color: dtbFeedback.error ? '#DC2626' : '#16A34A',
                fontWeight: 600
              }}
            >
              {dtbFeedback.message}
            </div>
          )}

          <div style={{ marginTop: '0.5rem', fontSize: '0.72rem', color: '#64748B', lineHeight: '1.4' }}>
            ⏱ Stock is reserved for 12 hours upon code submission while our finance team confirms your DTB payment.
          </div>
        </div>
      </div>
    );
  };

  const handleSubmitManualClaim = async (e) => {
    e?.preventDefault();
    if (!activeOrder?.orderId) return;
    const cleanCode = claimMpesaCode.trim().toUpperCase();
    if (!cleanCode) {
      setClaimFeedback({ error: true, message: 'Enter your M-Pesa confirmation code.' });
      return;
    }

    setSubmittingClaim(true);
    setClaimFeedback(null);
    try {
      const res = await claimOrderPayment(
        activeOrder.orderId,
        {
          orderNumber: (claimOrderNumber || activeOrder.orderNumber || '').trim().toUpperCase(),
          mpesaCode: cleanCode,
          sessionId: getFunnelSessionId(),
          token: activeOrder.accessToken
        },
        {
          headers: activeOrder.accessToken
            ? { 'X-Order-Access-Token': activeOrder.accessToken }
            : {}
        }
      );

      stopPolling();
      clearCart();
      try {
        localStorage.removeItem(LOCAL_DRAFT_STORAGE_KEY);
        sessionStorage.removeItem(SESSION_PAY_STATE_KEY);
      } catch { }

      setClaimSubmitted(true);
      setShowClaimForm(false);
      setPaymentState('review');
      setCanRetryPayment(false);
      setClaimFeedback({
        error: false,
        message: res?.data?.message || 'Claim submitted. Our team will verify it against the M-Pesa statement.'
      });
      showNotification?.('Confirmation code submitted! Redirecting to your order...', 'success');

      const targetId = activeOrder.orderNumber || activeOrder.orderId;
      const targetUrl = activeOrder.accessToken
        ? `/track-order/${targetId}?token=${encodeURIComponent(activeOrder.accessToken)}`
        : `/track-order/${targetId}`;
      setTimeout(() => {
        navigate(targetUrl, { state: { ...activeOrder, paymentStatus: 'payment_reported', mpesaCode: cleanCode, fromCheckout: true } });
      }, 1000);
    } catch (err) {
      setClaimFeedback({
        error: true,
        message: err?.response?.data?.message || 'Could not submit confirmation code. Please try again.'
      });
    } finally {
      setSubmittingClaim(false);
    }
  };

  const isFormLocked = paymentState !== 'idle' && paymentState !== 'failed';
  const effectiveDisplayAmount = activeOrder?.total ?? pricing.total ?? localItemsTotal;

  if (authLoading) {
    return (
      <div className="checkout-page" style={{ minHeight: '80vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <BrandLoader minHeight="70vh" subtitle="PREPARING CHECKOUT" />
      </div>
    );
  }

  if (cart.length === 0 && !activeOrder) {
    return (
      <main className="checkout-page">
        <div className="checkout-container" style={{ maxWidth: '640px', textAlign: 'center', paddingTop: '2rem' }}>
          <div className="chk-card-panel" style={{ padding: '3rem 1.75rem' }}>
            <FaShoppingBag size={36} style={{ opacity: 0.45, marginBottom: '0.75rem' }} />
            <h1 style={{ fontSize: '1.5rem', marginBottom: '0.5rem' }}>Your cart is empty</h1>
            <p style={{ color: 'var(--chk-text-muted)', marginBottom: '1.5rem' }}>
              Add freshly roasted highland coffee to your cart to proceed to checkout.
            </p>
            <Link to="/" className="chk-gold-pay-btn" style={{ display: 'inline-flex', width: 'auto', padding: '0 1.75rem', textDecoration: 'none' }}>
              Return to Shop
            </Link>
          </div>
        </div>
      </main>
    );
  }

  const remainingForFreeDelivery = pricing.freeDeliveryThreshold && pricing.itemsTotal - pricing.discount < pricing.freeDeliveryThreshold
    ? pricing.freeDeliveryThreshold - (pricing.itemsTotal - pricing.discount)
    : 0;

  return (
    <main className="checkout-page">
      <div className="checkout-container">
        {/* ── Slim 2-Step Progress Indicator: Delivery and payment → Confirmation ── */}
        <nav className="chk-slim-progress" aria-label="Checkout progress">
          <div className="chk-slim-step active">
            <span className="chk-slim-dot">1</span>
            <span className="chk-slim-label">Delivery and payment</span>
          </div>
          <div className="chk-slim-divider" />
          <div className={`chk-slim-step ${paymentState === 'succeeded' ? 'active' : ''}`}>
            <span className="chk-slim-dot">{paymentState === 'succeeded' ? <FaCheck size={10} /> : '2'}</span>
            <span className="chk-slim-label">Confirmation</span>
          </div>
        </nav>

        {/* ── Alerts for price changes, stock issues, or uncovered zones ── */}
        {pricing.priceChanged && (
          <div className="chk-alert-banner warning" role="status">
            <FaExclamationTriangle />
            <span>One or more item prices were updated to reflect the latest store pricing. Please review your total before paying.</span>
          </div>
        )}

        {pricingIssue && (
          <div className="chk-alert-banner error" role="alert">
            <FaExclamationTriangle />
            <div>
              <strong>{pricingIssue.message}</strong>
            </div>
          </div>
        )}

        {/* ── Two-Column Single-Page Layout (Form Left, Summary + Pay Right) ── */}
        <form className="chk-single-grid" onSubmit={handlePayWithMpesa} noValidate>
          {/* LEFT COLUMN: 5-Field Delivery Form */}
          <section className={`chk-card-panel chk-form-column ${isFormLocked ? 'is-locked' : ''}`} aria-label="Delivery details">
            <div className="chk-panel-header">
              <h1 className="chk-panel-title">Delivery Details</h1>
              {isFormLocked && (
                <span className="chk-locked-pill">
                  <FaLock size={11} /> Locked during payment
                </span>
              )}
            </div>

            {/* Field 1: Phone number (+254 prefilled) + Unticked Consent Checkbox */}
            <div className="chk-field-group">
              <label htmlFor="chk-phone" className="chk-label">
                M-Pesa Phone Number <span className="chk-req">*</span>
              </label>
              <input
                id="chk-phone"
                name="phone"
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                disabled={isFormLocked}
                className={`chk-input ${touched.phone && fieldErrors.phone ? 'has-error' : ''}`}
                value={form.phone}
                onChange={(e) => handleFieldChange('phone', normalizePhoneInput(e.target.value))}
                onBlur={() => handleFieldBlur('phone')}
                placeholder="+254 712 345 678"
                aria-invalid={Boolean(touched.phone && fieldErrors.phone)}
                aria-describedby={touched.phone && fieldErrors.phone ? 'chk-phone-error' : 'chk-phone-hint'}
              />
              <span id="chk-phone-hint" className="chk-field-hint">
                We will send the M-Pesa payment prompt to this number.
              </span>
              {touched.phone && fieldErrors.phone && (
                <p id="chk-phone-error" className="chk-error-msg" role="alert">
                  {fieldErrors.phone}
                </p>
              )}
            </div>

            {/* Field 2: Full name (single field) */}
            <div className="chk-field-group">
              <label htmlFor="chk-name" className="chk-label">
                Full Name <span className="chk-req">*</span>
              </label>
              <input
                id="chk-name"
                name="name"
                type="text"
                autoComplete="name"
                disabled={isFormLocked}
                className={`chk-input ${touched.name && fieldErrors.name ? 'has-error' : ''}`}
                value={form.name}
                onChange={(e) => handleFieldChange('name', e.target.value)}
                onBlur={() => handleFieldBlur('name')}
                placeholder="e.g. Wanjiku Kamau"
                aria-invalid={Boolean(touched.name && fieldErrors.name)}
                aria-describedby={touched.name && fieldErrors.name ? 'chk-name-error' : undefined}
              />
              {touched.name && fieldErrors.name && (
                <p id="chk-name-error" className="chk-error-msg" role="alert">
                  {fieldErrors.name}
                </p>
              )}
            </div>

            {/* Field 3: Email Address (Required for official receipt & tracking ID) */}
            <div className="chk-field-group">
              <label htmlFor="chk-email" className="chk-label">
                Email Address <span className="chk-req">*</span>
              </label>
              <input
                id="chk-email"
                name="email"
                type="email"
                autoComplete="email"
                disabled={isFormLocked}
                className={`chk-input ${touched.email && fieldErrors.email ? 'has-error' : ''}`}
                value={form.email}
                onChange={(e) => handleFieldChange('email', e.target.value)}
                onBlur={() => handleFieldBlur('email')}
                placeholder="e.g. name@example.com"
                aria-invalid={Boolean(touched.email && fieldErrors.email)}
                aria-describedby={touched.email && fieldErrors.email ? 'chk-email-error' : 'chk-email-hint'}
              />
              <span id="chk-email-hint" className="chk-field-hint">
                We will email your official tax receipt and courier tracking ID here.
              </span>
              {touched.email && fieldErrors.email && (
                <p id="chk-email-error" className="chk-error-msg" role="alert">
                  {fieldErrors.email}
                </p>
              )}
            </div>

            {/* Field 4: County and Sub-County */}
            <div className="chk-two-col-fields">
              <div className="chk-field-group">
                <label htmlFor="chk-county" className="chk-label">
                  County <span className="chk-req">*</span>
                </label>
                <select
                  id="chk-county"
                  name="county"
                  disabled={isFormLocked}
                  className={`chk-input chk-select ${touched.county && fieldErrors.county ? 'has-error' : ''}`}
                  value={form.county}
                  onChange={(e) => handleFieldChange('county', e.target.value)}
                  onBlur={() => handleFieldBlur('county')}
                  aria-invalid={Boolean(touched.county && fieldErrors.county)}
                  aria-describedby={touched.county && fieldErrors.county ? 'chk-county-error' : undefined}
                >
                  <option value="">Select county ({kenyanCounties.length} counties)</option>
                  {kenyanCounties.map((c) => {
                    const feeVal = countyPriceMap[normalizeCountyKey(c)];
                    return (
                      <option key={c} value={c}>
                        {c}{feeVal !== undefined ? ` — KES ${Number(feeVal).toLocaleString()}` : ''}
                      </option>
                    );
                  })}
                </select>
                {touched.county && fieldErrors.county && (
                  <p id="chk-county-error" className="chk-error-msg" role="alert">
                    {fieldErrors.county}
                  </p>
                )}
              </div>

              <div className="chk-field-group">
                <label htmlFor="chk-subcounty" className="chk-label">
                  Sub-County <span className="chk-req">*</span>
                </label>
                <select
                  id="chk-subcounty"
                  name="subCounty"
                  disabled={isFormLocked || !form.county || availableSubCounties.length === 0}
                  className={`chk-input chk-select ${touched.subCounty && fieldErrors.subCounty ? 'has-error' : ''}`}
                  value={form.subCounty}
                  onChange={(e) => handleFieldChange('subCounty', e.target.value)}
                  onBlur={() => handleFieldBlur('subCounty')}
                  aria-invalid={Boolean(touched.subCounty && fieldErrors.subCounty)}
                  aria-describedby={touched.subCounty && fieldErrors.subCounty ? 'chk-subcounty-error' : undefined}
                >
                  <option value="">{form.county ? 'Select sub-county' : 'Choose a county first'}</option>
                  {availableSubCounties.map((sc) => (
                    <option key={sc} value={sc}>{sc}</option>
                  ))}
                </select>
                {touched.subCounty && fieldErrors.subCounty && (
                  <p id="chk-subcounty-error" className="chk-error-msg" role="alert">
                    {fieldErrors.subCounty}
                  </p>
                )}
              </div>
            </div>

            {/* Field 5: Town and Specific Location (Optional) */}
            <div className="chk-two-col-fields">
              <div className="chk-field-group">
                <label htmlFor="chk-town" className="chk-label">
                  Town <span className="chk-req">*</span>
                </label>
                <select
                  id="chk-town"
                  name="town"
                  disabled={isFormLocked || !form.county || (availableSubCounties.length > 0 && !form.subCounty)}
                  className={`chk-input chk-select ${touched.town && fieldErrors.town ? 'has-error' : ''}`}
                  value={form.town}
                  onChange={(e) => handleFieldChange('town', e.target.value)}
                  onBlur={() => handleFieldBlur('town')}
                  aria-invalid={Boolean(touched.town && fieldErrors.town)}
                  aria-describedby={touched.town && fieldErrors.town ? 'chk-town-error' : undefined}
                >
                  <option value="">
                    {!form.county
                      ? 'Choose a county first'
                      : (availableSubCounties.length > 0 && !form.subCounty ? 'Choose a sub-county first' : 'Select town')}
                  </option>
                  {otherCountyTowns.length > 0 && form.subCounty ? (
                    <>
                      <optgroup label={`${form.subCounty} Towns & Areas`}>
                        {primaryTowns.map((t) => (
                          <option key={t} value={t}>{t}</option>
                        ))}
                      </optgroup>
                      <optgroup label={`More Towns in ${form.county}`}>
                        {otherCountyTowns.map((t) => (
                          <option key={`other-${t}`} value={t}>{t}</option>
                        ))}
                      </optgroup>
                    </>
                  ) : (
                    primaryTowns.map((t) => (
                      <option key={t} value={t}>{t}</option>
                    ))
                  )}
                </select>
                {touched.town && fieldErrors.town && (
                  <p id="chk-town-error" className="chk-error-msg" role="alert">
                    {fieldErrors.town}
                  </p>
                )}
              </div>

              <div className="chk-field-group">
                <label htmlFor="chk-address" className="chk-label">
                  Specific Location (Optional)
                </label>
                <input
                  id="chk-address"
                  name="address"
                  type="text"
                  autoComplete="street-address"
                  disabled={isFormLocked}
                  className="chk-input"
                  value={form.address}
                  onChange={(e) => handleFieldChange('address', e.target.value)}
                  onBlur={() => handleFieldBlur('address')}
                  placeholder="Building, estate, road, or landmark (optional)"
                />
              </div>
            </div>
          </section>

          {/* RIGHT COLUMN: Order Summary & Pay Action */}
          <aside className="chk-card-panel chk-summary-column" aria-label="Order summary and payment">
            <h2 className="chk-panel-title" style={{ marginBottom: '1rem' }}>Order Summary</h2>

            {/* Cart Items List */}
            <div className="chk-items-list">
              {cart.map((item, idx) => {
                const qty = Number(item.quantity) || 1;
                const lineTotal = (Number(item.price) || 0) * qty;
                const isOos = isProductOutOfStock(item);
                return (
                  <div key={`${item.productId || item._id || idx}-${item.size || 'std'}`} className="chk-item-row">
                    <div className="chk-item-meta">
                      <div className="chk-item-name">{item.name}</div>
                      <div className="chk-item-sub">
                        {item.size || '250g'}{item.grind ? ` • ${item.grind}` : ''} • Qty {qty}
                      </div>
                      {isOos && (
                        <div className="chk-error-msg" role="alert">
                          {item.name} is out of stock.
                        </div>
                      )}
                    </div>
                    <div className="chk-item-price">
                      KES {lineTotal.toLocaleString()}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Promo code collapsed behind "Have a promo code?" link */}
            <div className="chk-promo-collapse">
              {!showPromoInput ? (
                <button
                  type="button"
                  className="chk-promo-toggle-link"
                  onClick={() => setShowPromoInput(true)}
                  disabled={isFormLocked}
                >
                  Have a promo code?
                </button>
              ) : (
                <div className="chk-promo-box">
                  <label htmlFor="chk-promo-input" className="chk-label" style={{ fontSize: '0.8rem' }}>
                    Promo Code
                  </label>
                  <div className="chk-promo-row">
                    <input
                      id="chk-promo-input"
                      type="text"
                      disabled={isFormLocked}
                      className="chk-input"
                      value={promoCodeInput}
                      onChange={(e) => setPromoCodeInput(e.target.value.toUpperCase())}
                      placeholder="Enter promo code"
                    />
                    <button
                      type="button"
                      className="chk-promo-apply-btn"
                      onClick={handleApplyPromo}
                      disabled={isFormLocked}
                    >
                      Apply
                    </button>
                  </div>
                  {promoFeedback && (
                    <p
                      className={promoFeedback.valid ? 'chk-promo-msg valid' : 'chk-promo-msg invalid'}
                      role="status"
                    >
                      {promoFeedback.message}
                    </p>
                  )}
                </div>
              )}
            </div>

            {/* Totals Breakdown */}
            <div className="chk-totals-block">
              <div className="chk-summary-line">
                <span>Items total</span>
                <strong>KES {(pricing.itemsTotal ?? localItemsTotal).toLocaleString()}</strong>
              </div>

              {pricing.discount > 0 && (
                <div className="chk-summary-line discount">
                  <span>Discount {appliedPromoCode ? `(${appliedPromoCode})` : ''}</span>
                  <strong>- KES {pricing.discount.toLocaleString()}</strong>
                </div>
              )}

              <div className="chk-summary-line">
                <span>Delivery</span>
                {pricing.deliveryFee === null ? (
                  <span className="chk-delivery-pending">Choose a county to see the cost</span>
                ) : pricing.deliveryFee === 0 ? (
                  <strong style={{ color: '#10B981' }}>FREE</strong>
                ) : (
                  <strong>KES {pricing.deliveryFee.toLocaleString()}</strong>
                )}
              </div>

              {pricing.freeDeliveryThreshold && remainingForFreeDelivery > 0 && (
                <div className="chk-free-delivery-hint">
                  Add KES {remainingForFreeDelivery.toLocaleString()} more for free delivery.
                </div>
              )}

              <div className="chk-summary-total-line">
                <span>Total</span>
                <strong>
                  {pricing.total === null && !activeOrder?.total
                    ? 'Choose a county to see the cost'
                    : `KES ${Number(effectiveDisplayAmount || 0).toLocaleString()}`}
                </strong>
              </div>
            </div>

            {/* Payment Method Selector (M-Pesa Express vs DTB Paybill) */}
            <div className="chk-payment-method-selector" style={{ margin: '0 0 1rem', textAlign: 'left' }}>
              <div style={{ fontSize: '0.82rem', fontWeight: 700, color: '#1E293B', marginBottom: '0.45rem' }}>
                Select Payment Channel:
              </div>
              <div className="chk-payment-method-grid">
                <div
                  role="button"
                  tabIndex={0}
                  onClick={switchToStk}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      switchToStk();
                    }
                  }}
                  style={{
                    padding: '0.75rem',
                    borderRadius: '10px',
                    border: `2px solid ${paymentMethodChoice === 'stk' ? '#F59E0B' : '#E2E8F0'}`,
                    background: paymentMethodChoice === 'stk' ? '#FFFBEB' : '#FFFFFF',
                    cursor: 'pointer',
                    transition: 'all 0.2s ease'
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '2px' }}>
                    <strong style={{ fontSize: '0.82rem', color: '#0F172A' }}>M-Pesa Express</strong>
                    {paymentMethodChoice === 'stk' && <span style={{ color: '#F59E0B', fontSize: '0.85rem', fontWeight: 900 }}>✓</span>}
                  </div>
                  <div style={{ fontSize: '0.72rem', color: '#64748B' }}>Instant PIN prompt on phone</div>
                </div>

                <div
                  role="button"
                  tabIndex={0}
                  onClick={switchToDtbPaybill}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      switchToDtbPaybill();
                    }
                  }}
                  style={{
                    padding: '0.75rem',
                    borderRadius: '10px',
                    border: `2px solid ${paymentMethodChoice === 'dtb_paybill' ? '#F59E0B' : '#E2E8F0'}`,
                    background: paymentMethodChoice === 'dtb_paybill' ? '#FFFBEB' : '#FFFFFF',
                    cursor: 'pointer',
                    transition: 'all 0.2s ease'
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '2px' }}>
                    <strong style={{ fontSize: '0.82rem', color: '#0F172A' }}>DTB Paybill</strong>
                    {paymentMethodChoice === 'dtb_paybill' && <span style={{ color: '#F59E0B', fontSize: '0.85rem', fontWeight: 900 }}>✓</span>}
                  </div>
                  <div style={{ fontSize: '0.72rem', color: '#64748B' }}>Paybill 516600 (Manual code)</div>
                </div>
              </div>
            </div>

            {/* Reconnecting banner on poll error or offline state */}
            {pollReconnecting && paymentState !== 'connection_lost' && (
              <div className="chk-alert-banner warning" role="status" style={{ marginBottom: '0.75rem' }}>
                <FaExclamationTriangle />
                <span>Connection problem. Your payment may still be processing. Reconnecting...</span>
              </div>
            )}

            {/* Payment Action Button */}
            <div>
              <button
                type="submit"
                className="chk-gold-pay-btn"
                disabled={!isFormValid || calculatingTotals || paymentState !== 'idle'}
              >
                {paymentState === 'submitting' ? (
                  <span>{paymentMethodChoice === 'dtb_paybill' ? 'Preparing DTB Paybill...' : 'Sending M-Pesa prompt...'}</span>
                ) : (
                  <span>
                    {paymentMethodChoice === 'dtb_paybill'
                      ? `Proceed to DTB Paybill${pricing.total !== null ? ` (KES ${pricing.total.toLocaleString()})` : ''}`
                      : `Pay with M-Pesa${pricing.total !== null ? ` (KES ${pricing.total.toLocaleString()})` : ''}`}
                  </span>
                )}
              </button>
            </div>

            {/* Active Payment Popup Modal */}
            {paymentState !== 'idle' && paymentState !== 'submitting' && (
              <div className="chk-pay-modal-backdrop" role="dialog" aria-modal="true" aria-live="polite" aria-atomic="true">
                <div className={`chk-pay-modal chk-waiting-card state-${paymentState}`} role="status">
                  {/* DTB Paybill Entry State */}
                  {paymentState === 'dtb_paybill' && (
                    <>
                      <h3 className="chk-waiting-title">DTB Paybill</h3>
                      <p className="chk-waiting-desc">
                        Transfer KES {Number(effectiveDisplayAmount || 0).toLocaleString()} to Paybill 516600, then enter your M-Pesa code below.
                      </p>
                      {activeOrder?.orderNumber && (
                        <p className="chk-waiting-order-ref" style={{ marginBottom: '0.75rem' }}>
                          Order #{activeOrder.orderNumber}
                        </p>
                      )}
                      {renderDtbPaybillCard()}
                      <div style={{ marginTop: '0.85rem', display: 'flex', flexDirection: 'column', gap: '0.6rem', alignItems: 'center' }}>
                        <button
                          type="button"
                          className="chk-promo-toggle-link"
                          style={{ fontSize: '0.82rem' }}
                          onClick={switchToStk}
                        >
                          Switch to M-Pesa Express instead
                        </button>
                        <button
                          type="button"
                          className="chk-cancel-payment-btn"
                          onClick={handleCancelPayment}
                        >
                          Cancel
                        </button>
                      </div>
                    </>
                  )}

                  {/* 1. Connection lost on Pay request */}
                  {paymentState === 'connection_lost' && (
                    <>
                      <div className="chk-waiting-spinner" aria-hidden="true" />
                      <h3 className="chk-waiting-title">Connection problem</h3>
                      <p className="chk-waiting-desc">
                        We lost connection while checking M-Pesa. Tap Check status if you entered your PIN, or try again.
                      </p>
                      {activeOrder?.orderNumber && (
                        <p className="chk-waiting-order-ref">Order #{activeOrder.orderNumber}</p>
                      )}
                      <div className="chk-waiting-actions" style={{ marginTop: '0.85rem', display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                        {activeOrder && (
                          <button
                            type="button"
                            className="chk-gold-pay-btn"
                            onClick={() => pollStatusOnce(activeOrder)}
                          >
                            Check payment status
                          </button>
                        )}
                        <button
                          type="button"
                          className="chk-promo-toggle-link"
                          style={{ fontSize: '0.84rem' }}
                          onClick={() => activeOrder ? initiatePaymentForOrder(activeOrder, { isNewClick: true }) : handlePayWithMpesa(null, 'stk')}
                        >
                          Try M-Pesa prompt again
                        </button>
                        <button
                          type="button"
                          className="chk-cancel-payment-btn"
                          onClick={handleCancelPayment}
                        >
                          Cancel
                        </button>
                      </div>
                    </>
                  )}

                  {/* 2. Normal waiting state — simple, clean, non-repetitive */}
                  {paymentState === 'waiting' && (
                    <>
                      <div className="chk-waiting-spinner" aria-hidden="true" />
                      <h3 className="chk-waiting-title">Enter your M-Pesa PIN</h3>
                      <p className="chk-waiting-desc" style={{ fontWeight: 600, color: 'var(--chk-text-main)', marginBottom: '0.2rem' }}>
                        Sent to {form.phone.trim() || 'your phone'} · KES {Number(effectiveDisplayAmount || 0).toLocaleString()}
                      </p>
                      <p className="chk-waiting-order-ref">
                        {businessDisplayName}{activeOrder?.orderNumber ? ` · #${activeOrder.orderNumber}` : ''}
                      </p>
                      <div className="chk-waiting-actions" style={{ marginTop: '1rem', display: 'flex', flexDirection: 'column', gap: '0.6rem', alignItems: 'center' }}>
                        <button
                          type="button"
                          className="chk-gold-pay-btn"
                          onClick={() => activeOrder && pollStatusOnce(activeOrder)}
                        >
                          Check payment status
                        </button>
                        <button
                          type="button"
                          className="chk-cancel-payment-btn"
                          onClick={handleCancelPayment}
                        >
                          Cancel
                        </button>
                      </div>
                    </>
                  )}

                  {/* 3. PHONE_BUSY state with countdown on Try again button */}
                  {paymentState === 'phone_busy' && (
                    <>
                      <h3 className="chk-waiting-title">Another M-Pesa request is in progress</h3>
                      <p className="chk-waiting-desc">
                        Your phone has another M-Pesa request in progress. Finish or cancel it, then tap Try again.
                      </p>
                      <div className="chk-waiting-actions" style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                        <button
                          type="button"
                          className="chk-gold-pay-btn"
                          disabled={retryCountdownSec > 0}
                          onClick={() => activeOrder ? initiatePaymentForOrder(activeOrder, { isNewClick: true }) : handlePayWithMpesa(null, 'stk')}
                        >
                          <FaRedo size={12} />
                          <span>
                            {retryCountdownSec > 0
                              ? `Try M-Pesa prompt again (${retryCountdownSec}s)`
                              : 'Try M-Pesa prompt again'}
                          </span>
                        </button>
                        <button
                          type="button"
                          className="chk-cancel-payment-btn"
                          onClick={handleCancelPayment}
                        >
                          Cancel
                        </button>
                      </div>
                    </>
                  )}

                  {/* 4. Confirmed failure state (e.g. Request Cancelled by user) */}
                  {paymentState === 'failed' && (
                    <>
                      <h3 className="chk-waiting-title">Payment not completed</h3>
                      <p className="chk-waiting-desc">
                        {paymentMessage || 'M-Pesa payment was cancelled or declined. No money was deducted.'}
                      </p>
                      <div className="chk-waiting-actions" style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                        <button
                          type="button"
                          className="chk-gold-pay-btn"
                          onClick={() => activeOrder ? initiatePaymentForOrder(activeOrder, { isNewClick: true }) : handlePayWithMpesa(null, 'stk')}
                        >
                          <FaRedo size={12} />
                          <span>Try M-Pesa prompt again</span>
                        </button>
                        <button
                          type="button"
                          className="chk-cancel-payment-btn"
                          onClick={handleCancelPayment}
                        >
                          Cancel
                        </button>
                      </div>
                    </>
                  )}

                  {/* 5. Unknown outcome state (canRetry only true after STK_RETRY_SAFE_WINDOW_MS) */}
                  {paymentState === 'unknown' && (
                    <>
                      <div className="chk-waiting-spinner" aria-hidden="true" />
                      <h3 className="chk-waiting-title">Confirming your M-Pesa payment</h3>
                      <p className="chk-waiting-desc">{paymentMessage}</p>
                      {activeOrder?.orderNumber && (
                        <p className="chk-waiting-order-ref" style={{ marginBottom: '0.5rem' }}>
                          Order #{activeOrder.orderNumber}
                        </p>
                      )}

                      {canRetryPayment && (
                        <>
                          <div className="chk-alert-banner warning" style={{ textAlign: 'left', marginTop: '0.6rem', marginBottom: '0.6rem' }}>
                            <FaExclamationTriangle />
                            <span>
                              {warningBanner || "If you received an M-Pesa confirmation SMS, don't pay again."}
                            </span>
                          </div>
                          <button
                            type="button"
                            className="chk-gold-pay-btn"
                            onClick={() => activeOrder && initiatePaymentForOrder(activeOrder, { isNewClick: true })}
                          >
                            <FaRedo size={12} />
                            <span>Try again</span>
                          </button>
                        </>
                      )}
                    </>
                  )}

                  {/* 6. Review state: DTB Paybill verification ONLY for DTB Paybill orders; honest STK pending state for M-Pesa Express */}
                  {paymentState === 'review' && (
                    paymentMethodChoice === 'dtb_paybill' ? (
                      <div className="chk-review-reserved-box" style={{ textAlign: 'left', padding: '0.25rem 0' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.65rem' }}>
                          <span style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            width: '26px',
                            height: '26px',
                            borderRadius: '50%',
                            background: '#DCFCE7',
                            color: '#166534',
                            fontWeight: 800,
                            fontSize: '0.9rem',
                            flexShrink: 0
                          }}>✓</span>
                          <div>
                            <h3 style={{ margin: 0, fontSize: '0.95rem', fontWeight: 800, color: '#0F172A' }}>
                              Order #{activeOrder?.orderNumber} Placed & Reserved
                            </h3>
                            <span style={{ fontSize: '0.74rem', color: '#166534', fontWeight: 600 }}>
                              Payment Being Verified
                            </span>
                          </div>
                        </div>

                        <p style={{ fontSize: '0.82rem', color: '#475569', lineHeight: 1.5, margin: '0 0 0.75rem' }}>
                          Your payment is being verified and your order is reserved. You'll receive a receipt by email as soon as it's confirmed.
                        </p>

                        <div className="chk-alert-banner warning" style={{ textAlign: 'left', marginTop: '0.25rem', marginBottom: '0.85rem', fontSize: '0.78rem' }}>
                          <FaExclamationTriangle />
                          <span>If you already transferred via M-Pesa, please do not pay again.</span>
                        </div>

                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginBottom: '0.75rem' }}>
                          <Link
                            to={`/track-order/${activeOrder?.orderNumber || activeOrder?.orderId || ''}${activeOrder?.accessToken ? `?token=${encodeURIComponent(activeOrder.accessToken)}` : ''}`}
                            className="chk-gold-pay-btn"
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              textDecoration: 'none',
                              padding: '0.8rem 1rem',
                              fontSize: '0.9rem',
                              fontWeight: 700
                            }}
                          >
                            Track Order &amp; View Receipt →
                          </Link>
                        </div>
                      </div>
                    ) : (
                      <>
                        <h3 className="chk-waiting-title">M-Pesa confirmation not received</h3>
                        <p className="chk-waiting-desc">
                          We have not received confirmation from M-Pesa for this payment yet. If you cancelled the prompt or did not enter your PIN, tap Try M-Pesa prompt again.
                        </p>
                        <div className="chk-alert-banner warning" style={{ textAlign: 'left', marginTop: '0.4rem', marginBottom: '0.75rem', fontSize: '0.78rem' }}>
                          <FaExclamationTriangle />
                          <span>If you already received an M-Pesa SMS deduction, do not pay again — tap Check payment status.</span>
                        </div>
                        <div className="chk-waiting-actions" style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                          {activeOrder && (
                            <button
                              type="button"
                              className="chk-gold-pay-btn"
                              onClick={() => pollStatusOnce(activeOrder)}
                            >
                              Check payment status
                            </button>
                          )}
                          <button
                            type="button"
                            className="chk-promo-toggle-link"
                            style={{ fontSize: '0.84rem' }}
                            onClick={() => activeOrder ? initiatePaymentForOrder(activeOrder, { isNewClick: true }) : handlePayWithMpesa(null, 'stk')}
                          >
                            Try M-Pesa prompt again
                          </button>
                          <button
                            type="button"
                            className="chk-cancel-payment-btn"
                            onClick={handleCancelPayment}
                          >
                            Cancel
                          </button>
                        </div>
                      </>
                    )
                  )}

                  {/* Manual claim fallback only in unknown state */}
                  {paymentState === 'unknown' && (
                    <div style={{ marginTop: '0.85rem', paddingTop: '0.75rem', borderTop: '1px solid var(--chk-border)', textAlign: 'left' }}>
                      {claimSubmitted ? (
                        <p style={{ margin: 0, fontSize: '0.82rem', color: '#10B981', fontWeight: 700 }}>
                          ✓ {claimFeedback?.message || 'Confirmation code submitted for admin statement review.'}
                        </p>
                      ) : !showClaimForm ? (
                        <button
                          type="button"
                          className="chk-promo-toggle-link"
                          style={{ padding: 0, minHeight: '36px', fontSize: '0.82rem' }}
                          onClick={() => {
                            setClaimOrderNumber(activeOrder?.orderNumber || '');
                            setShowClaimForm(true);
                          }}
                        >
                          I've paid but it isn't confirmed
                        </button>
                      ) : (
                        <div className="chk-claim-form">
                          <div style={{ fontSize: '0.82rem', fontWeight: 700, marginBottom: '0.45rem' }}>
                            Submit M-Pesa Confirmation Code for Admin Review
                          </div>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                            <label htmlFor="chk-claim-order" className="chk-label" style={{ fontSize: '0.76rem', marginBottom: 0 }}>
                              Order Number
                            </label>
                            <input
                              id="chk-claim-order"
                              type="text"
                              className="chk-input"
                              value={claimOrderNumber}
                              onChange={(e) => setClaimOrderNumber(e.target.value.toUpperCase())}
                              placeholder="e.g. RF-2026-000123"
                            />
                            <label htmlFor="chk-claim-code" className="chk-label" style={{ fontSize: '0.76rem', marginBottom: 0 }}>
                              M-Pesa Confirmation Code
                            </label>
                            <input
                              id="chk-claim-code"
                              type="text"
                              className="chk-input"
                              value={claimMpesaCode}
                              onChange={(e) => setClaimMpesaCode(e.target.value.toUpperCase())}
                              placeholder="e.g. QKH7123456"
                            />
                            {claimFeedback?.message && (
                              <p className={claimFeedback.error ? 'chk-error-msg' : 'chk-promo-msg valid'} style={{ margin: 0 }}>
                                {claimFeedback.message}
                              </p>
                            )}
                            <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.25rem' }}>
                              <button
                                type="button"
                                className="chk-promo-apply-btn"
                                disabled={submittingClaim}
                                onClick={handleSubmitManualClaim}
                              >
                                {submittingClaim ? 'Submitting...' : 'Submit for review'}
                              </button>
                              <button
                                type="button"
                                className="chk-promo-toggle-link"
                                onClick={() => setShowClaimForm(false)}
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {paymentState === 'succeeded' && (
                    <>
                      <h3 className="chk-waiting-title">Payment confirmed!</h3>
                      <p className="chk-waiting-desc">{paymentMessage}</p>
                    </>
                  )}
                </div>
              </div>
            )}

            {/* Reassurance under the button, in one short block */}
            <div className="chk-reassurance-block">
              <div className="chk-reassurance-line">
                <FaLock size={12} />
                <strong>Secure checkout</strong>
              </div>
              {refundSummary && (
                <p className="chk-reassurance-refund">{refundSummary}</p>
              )}
              <div className="chk-reassurance-links">
                <button
                  type="button"
                  onClick={() => setShowRefundModal(true)}
                  className="chk-reassurance-link chk-reassurance-btn"
                  title="View Returns & Refund Guarantee"
                >
                  Returns &amp; refund policy
                </button>
              </div>
            </div>
          </aside>
        </form>
      </div>

      {/* In-Checkout Returns & Refund Policy Popup */}
      <RefundPolicyModal
        isOpen={showRefundModal}
        onClose={() => setShowRefundModal(false)}
        publicSettings={publicSettings}
      />
    </main>
  );
}

export default Checkout;
