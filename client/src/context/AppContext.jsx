// context/AppContext.js - COMPLETE REWRITTEN VERSION
import React, { createContext, useCallback, useEffect, useState, useMemo, useRef } from 'react';
import { useLocation } from 'react-router-dom';
import API, {
  tokenStore,
  silentRefreshSession,
  login as apiLogin,
  loginAdmin as apiLoginAdmin,
  googleLogin,
  getCurrentUser,
  updateProfile as apiUpdateProfile,
  changePassword as apiChangePassword,
  deleteAccount as apiDeleteAccount,
  getMyOrders,
  getDashboardStats,
  getSalesAnalytics,
  getAdminUsers,
  updateUserRole as apiUpdateUserRole,
  deleteUser as apiDeleteUser,
  getAdminOrders,
  getAdminProducts,
  getPublicSettings,
  getCart as apiGetCart,
  syncCart as apiSyncCart,
  verifyPassword as apiVerifyPassword,
  logAbandonedCheckout as apiLogAbandoned,
  getAbandonedCheckouts as apiGetAbandoned,
  unlockUserAccount as apiUnlockUser,
  resetUserSecurity as apiResetUserSecurity,
  generateUserPasswordReset as apiGenerateUserPasswordReset,
  unlockCustomerPassword as apiUnlockCustomerPassword,
  validateCart as apiValidateCart
} from '../api/api';
import { isProductOutOfStock, getAvailableStockCount } from '../utils/stockValidator';

export const AppContext = createContext(null);

const isJwtUnexpired = (jwt) => {
  if (!jwt || typeof jwt !== 'string') return false;
  try {
    const parts = jwt.split('.');
    if (parts.length !== 3) return false;
    const payload = JSON.parse(atob(parts[1]));
    if (!payload.exp) return true;
    // Allow 10s clock skew buffer
    return payload.exp * 1000 > Date.now() + 10000;
  } catch {
    return false;
  }
};

const isAdminAccount = (userObj) => {
  if (!userObj) return false;
  const r = String(userObj.role || userObj.userType || '').toLowerCase();
  return ['admin', 'super-admin', 'super_admin', 'owner', 'fulfillment_staff'].includes(r);
};

const readInitialScopedAuth = (pathnameOverride) => {
  try {
    if (typeof window === 'undefined') return { user: null, token: null, userType: null };
    const pathname = typeof pathnameOverride === 'string' ? pathnameOverride : window.location.pathname;
    const isAdminRoute = pathname.startsWith('/admin');
    const scope = isAdminRoute ? 'admin' : 'customer';
    const storageKey = isAdminRoute ? 'admin_auth' : 'customer_auth';
    const raw = localStorage.getItem(storageKey);
    if (!raw) return { user: null, token: null, userType: null };
    const parsed = JSON.parse(raw);
    if (!parsed?.user || !isJwtUnexpired(parsed.token)) {
      return { user: null, token: null, userType: null };
    }
    // Never hydrate an admin account into the public website, or a customer into /admin
    const userIsAdmin = isAdminAccount(parsed.user) || parsed.userType === 'admin';
    if (!isAdminRoute && userIsAdmin) {
      try { localStorage.removeItem('customer_auth'); } catch (_) {}
      return { user: null, token: null, userType: null };
    }
    if (isAdminRoute && !userIsAdmin) {
      return { user: null, token: null, userType: null };
    }
    tokenStore.set(parsed.token, scope);
    return {
      user: parsed.user,
      token: parsed.token,
      userType: isAdminRoute ? 'admin' : 'customer'
    };
  } catch {
    return { user: null, token: null, userType: null };
  }
};

const readCachedPublicSettings = () => {
  try {
    const cached = localStorage.getItem('rerendet_cached_settings') || sessionStorage.getItem('rerendet_cached_settings');
    return cached ? JSON.parse(cached) : null;
  } catch {
    return null;
  }
};

export function AppProvider({ children }) {
  const location = useLocation();
  const isAdminRouteNow = location.pathname.startsWith('/admin');
  const prevAdminRouteRef = useRef(isAdminRouteNow);
  const initialAuth = useMemo(() => readInitialScopedAuth(location.pathname), []); // eslint-disable-line react-hooks/exhaustive-deps
  const [user, setUser] = useState(initialAuth.user);
  const [token, setToken] = useState(initialAuth.token);
  const [userType, setUserType] = useState(initialAuth.userType);

  // Immediately isolate session when navigating between /admin/* and the public storefront
  useEffect(() => {
    if (prevAdminRouteRef.current === isAdminRouteNow) return;
    prevAdminRouteRef.current = isAdminRouteNow;
    const scoped = readInitialScopedAuth(location.pathname);
    setUser(scoped.user);
    setToken(scoped.token);
    setUserType(scoped.userType);
    if (!scoped.token) {
      tokenStore.clear(isAdminRouteNow ? 'admin' : 'customer');
    }
  }, [isAdminRouteNow, location.pathname]);
  const [loading, setLoading] = useState(false);
  const [authLoading, setAuthLoading] = useState(true);
  const hasBootstrappedRef = useRef(false);
  const [orderRefreshTrigger, setOrderRefreshTrigger] = useState(0); // Trigger for dashboard refresh

  // Notification system
  const [notifications, setNotifications] = useState([]);

  // Alert system (for backward compatibility)
  const [alert, setAlert] = useState({
    isVisible: false,
    message: '',
    type: 'info'
  });

  // Initialize cart from localStorage or empty array, purging any out-of-stock items immediately
  const [cart, setCartState] = useState(() => {
    try {
      const savedCart = localStorage.getItem('cart');
      if (!savedCart) return [];
      const parsedCart = JSON.parse(savedCart);
      return Array.isArray(parsedCart) ? parsedCart.filter(item => !isProductOutOfStock(item)) : [];
    } catch (error) {
      console.error('Error loading cart from localStorage:', error);
      return [];
    }
  });
  const [savedForLater, setSavedForLaterState] = useState(() => {
    try {
      const raw = localStorage.getItem('savedForLater');
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });
  const cartHydratedRef = useRef(false);
  const [isCartOpen, setIsCartOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [showAuthModal, setShowAuthModal] = useState(false);
  const [authView, setAuthView] = useState('login');

  // Save cart to localStorage whenever it changes
  useEffect(() => {
    try {
      localStorage.setItem('cart', JSON.stringify(cart));
    } catch (error) {
      console.error('Error saving cart to localStorage:', error);
    }
  }, [cart]);

  const [publicSettings, setPublicSettings] = useState(readCachedPublicSettings);
  const [settingsLoading, setSettingsLoading] = useState(() => !readCachedPublicSettings());
  const [globalMaintenance, setGlobalMaintenance] = useState(false);

  // Response interceptor to handle auth errors and maintenance
  // Interceptor removed: It was redundant with the one in src/api/api.js 
  // and causing double-redirect/loop issues during session expiration.
  // ==================== IDLE SESSION MANAGEMENT ====================
  const [isLocked, setIsLocked] = useState(false);
  const [sessionSecondsLeft, setSessionSecondsLeft] = useState(null);

  // Sync with backend SESSION_IDLE_TIMEOUT_MS (15m) so the 60s countdown modal
  // ALWAYS triggers before the backend hard-expires the admin session.
  const BACKEND_IDLE_CAP_MS = 15 * 60 * 1000;
  const WARNING_WINDOW_MS = 60 * 1000; // 60-second countdown inside SessionLock modal
  const configuredTimeoutMs = (publicSettings?.security?.sessionTimeout && Number(publicSettings.security.sessionTimeout) > 0)
    ? Number(publicSettings.security.sessionTimeout) * 60 * 60 * 1000
    : BACKEND_IDLE_CAP_MS;
  const EFFECTIVE_IDLE_LIMIT_MS = Math.min(configuredTimeoutMs, BACKEND_IDLE_CAP_MS);
  const IDLE_TIMEOUT = Math.max(60 * 1000, EFFECTIVE_IDLE_LIMIT_MS - WARNING_WINDOW_MS);

  const isAdminSessionUser = useCallback((u) => {
    if (!u) return false;
    const roleName = String(u.role || u.userType || '').toLowerCase();
    return u.userType === 'admin' || ['admin', 'super-admin', 'super_admin', 'owner'].includes(roleName);
  }, []);

  const checkForInactivity = useCallback(() => {
    if (!user || !token || !isAdminSessionUser(user)) {
      setSessionSecondsLeft(null);
      return;
    }
    if (isLocked) return;

    const lastActivityStr = localStorage.getItem('lastActivity');
    if (!lastActivityStr) {
      localStorage.setItem('lastActivity', Date.now().toString());
      setSessionSecondsLeft(Math.ceil(EFFECTIVE_IDLE_LIMIT_MS / 1000));
      return;
    }

    const lastActivity = parseInt(lastActivityStr, 10);
    if (Number.isNaN(lastActivity)) {
      localStorage.setItem('lastActivity', Date.now().toString());
      return;
    }

    const elapsed = Date.now() - lastActivity;
    const remainingSec = Math.max(0, Math.ceil((EFFECTIVE_IDLE_LIMIT_MS - elapsed) / 1000));
    setSessionSecondsLeft(remainingSec);

    if (elapsed >= IDLE_TIMEOUT) {
      console.log('🔒 Session countdown triggered due to inactivity');
      setIsLocked(true);
    }
  }, [user, token, isLocked, IDLE_TIMEOUT, EFFECTIVE_IDLE_LIMIT_MS, isAdminSessionUser]);

  const updateActivity = useCallback(() => {
    // Only update if countdown is not active
    if (!isLocked) {
      localStorage.setItem('lastActivity', Date.now().toString());
    }
  }, [isLocked]);

  // Unlock session (extend session, refresh server activity, & dismiss countdown modal)
  const unlockSession = useCallback(() => {
    setIsLocked(false);
    localStorage.setItem('lastActivity', Date.now().toString());
    setSessionSecondsLeft(Math.ceil(EFFECTIVE_IDLE_LIMIT_MS / 1000));
    // Ping backend so AdminSession.lastActivityAt is extended server-side
    API.get('/auth/me').catch(() => { });
  }, [EFFECTIVE_IDLE_LIMIT_MS]);

  // Expose manual test trigger for verification
  useEffect(() => {
    window.__triggerSessionTimeout = () => {
      console.log('🧪 Manual trigger: Session timeout countdown modal');
      setIsLocked(true);
    };
    return () => {
      delete window.__triggerSessionTimeout;
    };
  }, []);

  // Effect to track activity
  useEffect(() => {
    const events = ['mousedown', 'keydown', 'scroll', 'touchstart'];

    let timeoutId;
    const handleActivity = () => {
      if (!timeoutId) {
        timeoutId = setTimeout(() => {
          updateActivity();
          timeoutId = null;
        }, 1000);
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        checkForInactivity();
      }
    };

    if (user && !isLocked) {
      events.forEach(event => window.addEventListener(event, handleActivity));
      document.addEventListener('visibilitychange', handleVisibilityChange);

      if (!localStorage.getItem('lastActivity')) {
        updateActivity();
      }
    }

    return () => {
      events.forEach(event => window.removeEventListener(event, handleActivity));
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (timeoutId) clearTimeout(timeoutId);
    };
  }, [user, isLocked, updateActivity, checkForInactivity]);

  // Effect to check for inactivity every second (drives live header countdown & timely modal trigger)
  useEffect(() => {
    if (!user || !isAdminSessionUser(user)) {
      setSessionSecondsLeft(null);
      return;
    }
    if (isLocked) return;

    const interval = setInterval(checkForInactivity, 1000);
    checkForInactivity();

    return () => clearInterval(interval);
  }, [user, isLocked, checkForInactivity, isAdminSessionUser]);

  // ==================== NOTIFICATION SYSTEM ====================
  const lastNotifRef = useRef({ key: '', time: 0 });

  // Remove a specific notification
  const removeNotification = useCallback((id) => {
    setNotifications(prev => prev.filter(notification => notification.id !== id));
  }, []);

  // Clear all notifications
  const clearNotifications = useCallback(() => {
    setNotifications([]);
  }, []);

  // Add a new notification with deduplication and queue bounding
  const addNotification = useCallback((message, type = 'info', duration = 4500, title = null) => {
    if (!message) return null;

    // Deduplication check: suppress identical toasts firing within 1200ms
    const notifKey = `${type}:${typeof message === 'string' ? message : JSON.stringify(message)}`;
    const now = Date.now();
    if (lastNotifRef.current.key === notifKey && now - lastNotifRef.current.time < 1200) {
      return null;
    }
    lastNotifRef.current = { key: notifKey, time: now };

    const id = `${now}-${Math.random().toString(36).substring(2, 7)}`;
    const newNotification = {
      id,
      title,
      message,
      type,
      duration,
      createdAt: now
    };

    // Keep at most 4 active notifications simultaneously to avoid clutter
    setNotifications(prev => [...prev.slice(-3), newNotification]);

    // Auto-remove after duration
    if (duration > 0) {
      setTimeout(() => {
        setNotifications(prev => prev.filter(n => n.id !== id));
      }, duration);
    }

    return id;
  }, []);

  // Success notification
  const showSuccess = useCallback((message, duration = 4500, title = null) => {
    return addNotification(message, 'success', duration, title);
  }, [addNotification]);

  // Error notification
  const showError = useCallback((message, duration = 5000, title = null) => {
    return addNotification(message, 'error', duration, title);
  }, [addNotification]);

  // Warning notification
  const showWarning = useCallback((message, duration = 5000, title = null) => {
    return addNotification(message, 'warning', duration, title);
  }, [addNotification]);

  // Info notification
  const showInfo = useCallback((message, duration = 4500, title = null) => {
    return addNotification(message, 'info', duration, title);
  }, [addNotification]);

  // ==================== ALERT SYSTEM (Backward Compatibility) ====================

  const showAlert = useCallback((message, type = 'info') => {
    addNotification(message, type);
    setAlert({ isVisible: true, message, type });
  }, [addNotification]);

  const hideAlert = useCallback(() => {
    setAlert({ isVisible: false, message: '', type: 'info' });
  }, []);

  // Alias for backward compatibility
  const showNotification = showAlert;

  // ==================== AUTHENTICATION METHODS ====================

  const clearAuth = useCallback((role = null, skipBroadcast = false) => {
    const shouldSkipBroadcast = typeof role === 'boolean' ? role : skipBroadcast;
    const targetRole = typeof role === 'string' ? role : null;

    let hadStoredAuth = false;
    if (!targetRole || targetRole === 'admin') {
      if (localStorage.getItem('admin_auth')) hadStoredAuth = true;
      localStorage.removeItem('admin_auth');
    }
    if (!targetRole || targetRole === 'customer') {
      if (localStorage.getItem('customer_auth')) hadStoredAuth = true;
      localStorage.removeItem('customer_auth');
      if (user && userType !== 'admin') {
        setCartState([]);
      }
    }
    if (localStorage.getItem('auth')) hadStoredAuth = true;
    localStorage.removeItem('auth');
    localStorage.removeItem('lastActivity');

    const currentIsAdmin = userType === 'admin' || user?.role === 'super-admin' || user?.role === 'admin';
    const isOnAdminRoute = typeof window !== 'undefined' && window.location.pathname.startsWith('/admin');
    const shouldClearMemory =
      !targetRole ||
      (targetRole === 'admin' && (currentIsAdmin || isOnAdminRoute)) ||
      (targetRole === 'customer' && (!currentIsAdmin || !isOnAdminRoute));

    const hadMemoryAuth = Boolean(user || token || tokenStore.get());

    if (shouldClearMemory && hadMemoryAuth) {
      setUser(null);
      setToken(null);
      setUserType(null);
      setIsLocked(false);
      tokenStore.clear();
    } else if (shouldClearMemory) {
      tokenStore.clear();
    }

    // Synchronize across tabs only when an active session actually existed
    if (!shouldSkipBroadcast && (hadMemoryAuth || hadStoredAuth)) {
      try {
        if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
          const bc = new BroadcastChannel('rerendet_auth_sync');
          bc.postMessage({ type: 'LOGOUT', role: targetRole });
          bc.close();
        }
      } catch (_) { }
    }
  }, [userType, user, token]);

  // Map server-side cart to frontend structure
  const formatServerCart = useCallback((serverCart) => {
    if (!serverCart || !Array.isArray(serverCart)) return [];

    return serverCart.map(item => {
      const p = item.product || {};
      const baseProductId = p._id || item.product;
      let itemPrice = item.price ?? p.price ?? 0;

      // Ensure we get the correct price for the saved size if possible
      if (p.sizes && p.sizes.length > 0) {
        const sizeData = p.sizes.find(s => s.size === item.size);
        if (sizeData) {
          itemPrice = sizeData.price;
        }
      }

      return {
        _id: baseProductId,
        productId: baseProductId,
        name: item.name || p.name || 'Unknown Product',
        price: itemPrice,
        quantity: item.quantity || item.qty || 1,
        size: item.size || '250g',
        grind: item.grind,
        itemTotal: itemPrice * (item.quantity || item.qty || 1),
        availableStock: item.availableStock,
        inStock: item.inStock,
        images: p.images || [],
        category: p.category,
        roastLevel: p.roastLevel,
        origin: p.origin,
        flavorNotes: p.flavorNotes,
        badge: p.badge
      };
    });
  }, []);

  // Set authentication (strictly isolated: admin sessions never leak into storefront)
  const setAuth = useCallback((userData, authToken, type, skipBroadcast = false) => {
    if (!userData) {
      console.error('❌ Invalid auth data provided');
      return;
    }

    const isAdmin = type === 'admin' || isAdminAccount(userData);
    const effectiveType = isAdmin ? 'admin' : 'customer';
    const onAdminRoute = typeof window !== 'undefined' && window.location.pathname.startsWith('/admin');

    // Never allow an admin login to populate the public storefront state
    if (!onAdminRoute && effectiveType === 'admin') {
      try {
        localStorage.setItem('admin_auth', JSON.stringify({ user: userData, userType: 'admin', token: authToken }));
        if (authToken) tokenStore.set(authToken, 'admin');
      } catch (_) {}
      return;
    }

    setUser(userData);
    if (authToken) {
      setToken(authToken);
      tokenStore.set(authToken, effectiveType);
    }
    setUserType(effectiveType);
    setIsLocked(false);

    // Isolated storage: admin uses admin_auth, customer uses customer_auth
    try {
      const storageKey = effectiveType === 'admin' ? 'admin_auth' : 'customer_auth';
      localStorage.setItem(storageKey, JSON.stringify({ user: userData, userType: effectiveType, token: authToken }));
      localStorage.removeItem('auth'); // Purge legacy shared key
      localStorage.setItem('lastActivity', Date.now().toString());
    } catch (_) { }

    console.log('🔐 Persistent Auth active for:', userData.email, 'Type:', effectiveType);

    // Multi-tab broadcast
    if (!skipBroadcast) {
      try {
        if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
          const bc = new BroadcastChannel('rerendet_auth_sync');
          bc.postMessage({ type: 'LOGIN', user: userData, token: authToken, role: effectiveType });
          bc.close();
        }
      } catch (_) { }
    }

  }, []);



  // Validate JWT token
  const validateToken = useCallback((token) => {
    if (!token) {
      console.error('❌ No token provided for validation');
      return false;
    }

    try {
      const parts = token.split('.');
      if (parts.length !== 3) {
        console.error('❌ Invalid token structure');
        return false;
      }

      const payload = JSON.parse(atob(parts[1]));
      const currentTime = Date.now() / 1000;

      if (payload.exp && payload.exp < currentTime) {
        console.error('❌ Token expired');
        return false;
      }

      return true;
    } catch (error) {
      console.error('❌ Token validation failed:', error.message);
      return false;
    }
  }, []);

  // ==================== CART METHODS ====================

  const addToCart = useCallback((product, quantity = 1, selectedSize = null, selectedGrind = null) => {
    if (!product || !product._id) {
      console.error('❌ Cannot add product to cart: Missing _id');
      return;
    }

    const productId = product._id;
    const objectIdRegex = /^[0-9a-fA-F]{24}$/;
    if (!objectIdRegex.test(productId.toString())) {
      console.error('❌ Invalid product ID format:', productId);
      return;
    }

    // STRICT OUT-OF-STOCK CHECK: Never allow adding an out-of-stock product to cart!
    if (isProductOutOfStock(product)) {
      showError(`"${product.name || 'This coffee'}" is currently out of stock and cannot be added to your cart.`);
      // Auto-remove any existing occurrence of this product from cart
      setCartState(prevCart => prevCart.filter(item => item._id !== productId.toString() && item.productId !== productId.toString()));
      // Alert the admin immediately
      import('../api/api').then(m => m.reportOutOfStock(productId.toString())).catch(() => { });
      return;
    }

    const availableLimit = getAvailableStockCount(product);
    if (availableLimit <= 0) {
      showError(`"${product.name || 'This coffee'}" has 0 available units and cannot be added to cart.`);
      setCartState(prevCart => prevCart.filter(item => item._id !== productId.toString() && item.productId !== productId.toString()));
      return;
    }

    let addedSuccessfully = false;

    setCartState(prevCart => {
      let itemPrice = product.price;
      let finalSize = selectedSize || product.size || product.selectedSize || '250g';
      const finalGrind = selectedGrind || product.selectedGrind || product.grind || (product.roastLevel ? (product.defaultGrind || 'Beans') : undefined);

      if (product.sizes && product.sizes.length > 0) {
        const selectedSizeData = product.sizes.find(size => size.size === finalSize);
        if (selectedSizeData) {
          itemPrice = selectedSizeData.price;
        } else {
          itemPrice = product.sizes[0].price;
          finalSize = product.sizes[0].size;
        }
      }

      if (!itemPrice || itemPrice <= 0) {
        console.warn('⚠️ No valid price found for product, using default');
        itemPrice = 1000;
      }

      const existingItemIndex = prevCart.findIndex(item =>
        item._id === productId.toString() &&
        item.size === finalSize &&
        (!finalGrind || item.grind === finalGrind)
      );

      if (existingItemIndex > -1) {
        const existingItem = prevCart[existingItemIndex];
        const newTotalQty = existingItem.quantity + quantity;
        const maxAvail = getAvailableStockCount(product);

        if (maxAvail > 0 && newTotalQty > maxAvail) {
          showError(`Only ${maxAvail} unit(s) available in stock for "${product.name}". Cannot add more.`);
          return prevCart;
        }

        addedSuccessfully = true;
        return prevCart.map((item, index) =>
          index === existingItemIndex
            ? {
              ...item,
              quantity: newTotalQty,
              itemTotal: (newTotalQty) * item.price
            }
            : item
        );
      } else {
        const maxAvail = getAvailableStockCount(product);
        if (maxAvail > 0 && quantity > maxAvail) {
          showError(`Only ${maxAvail} unit(s) available in stock for "${product.name}".`);
          return prevCart;
        }

        addedSuccessfully = true;
        const cartItem = {
          _id: productId.toString(),
          productId: productId.toString(),
          name: product.name,
          price: itemPrice,
          quantity: quantity,
          size: finalSize,
          grind: finalGrind,
          itemTotal: itemPrice * quantity,
          images: product.images || [],
          category: product.category,
          roastLevel: product.roastLevel,
          origin: product.origin,
          flavorNotes: product.flavorNotes,
          badge: product.badge,
          inStock: product.inStock,
          availableStock: product.availableStock,
          inventory: product.inventory
        };

        console.log('🛒 Adding to cart:', cartItem);
        return [...prevCart, cartItem];
      }
    });

    if (addedSuccessfully) {
      const sizeText = selectedSize ? ` (${selectedSize})` : '';
      const finalGrind = selectedGrind || product.selectedGrind || product.grind;
      const grindText = finalGrind ? ` [${finalGrind}]` : '';
      showSuccess(`Added ${quantity} ${product.name}${sizeText}${grindText} to cart`);

    }
  }, [showSuccess, showError]);

  const removeFromCart = useCallback((productId, size = null, grind = null) => {
    setCartState(prevCart => {
      const updatedCart = prevCart.filter(item => {
        if (size && grind) {
          return !(item._id === productId && item.size === size && item.grind === grind);
        } else if (size) {
          return !(item._id === productId && item.size === size);
        } else {
          return item._id !== productId;
        }
      });

      console.log('🗑️ Removed from cart:', productId, size, grind);
      return updatedCart;
    });
    showInfo('Product removed from cart');

  }, [showInfo]);

  const updateCartQuantity = useCallback((productId, quantity, size = null, grind = null) => {
    if (quantity <= 0) {
      removeFromCart(productId, size, grind);
      return;
    }

    setCartState(prevCart => {
      const target = prevCart.find(item => item._id === productId && (!size || item.size === size) && (!grind || item.grind === grind));
      if (target && isProductOutOfStock(target)) {
        showError(`"${target.name}" is out of stock and was removed from your cart.`);
        return prevCart.filter(item => item._id !== productId);
      }

      return prevCart.map(item => {
        const match = size
          ? (item._id === productId && item.size === size && (!grind || item.grind === grind))
          : (item._id === productId);
        if (match) {
          const maxAvail = getAvailableStockCount(item);
          if (maxAvail > 0 && quantity > maxAvail) {
            showInfo(`Only ${maxAvail} unit(s) available in stock for ${item.name}`);
            return { ...item, quantity: maxAvail, itemTotal: item.price * maxAvail };
          }
          return { ...item, quantity, itemTotal: item.price * quantity };
        }
        return item;
      });
    });

  }, [removeFromCart, showError, showInfo]);

  const clearCart = useCallback(() => {
    setCartState([]);
    console.log('🛒 Cart cleared');
    showInfo('Cart cleared');

  }, [showInfo]);

  const saveForLater = useCallback((productId, size = null, grind = null) => {
    setCartState((prevCart) => {
      const target = prevCart.find((item) => {
        const id = item.productId || item._id || item.id;
        return id === productId && (!size || item.size === size) && (!grind || item.grind === grind);
      });
      if (!target) return prevCart;

      setSavedForLaterState((prevSaved) => {
        const exists = prevSaved.some((s) => {
          const sid = s.productId || s._id || s.id;
          return sid === productId && s.size === target.size && (s.grind || '') === (target.grind || '');
        });
        if (exists) return prevSaved;
        return [...prevSaved, { ...target }];
      });

      return prevCart.filter((item) => item !== target);
    });
    showInfo('Saved for later');
  }, [showInfo]);

  const moveToCart = useCallback((productId, size = null, grind = null) => {
    setSavedForLaterState((prevSaved) => {
      const target = prevSaved.find((item) => {
        const id = item.productId || item._id || item.id;
        return id === productId && (!size || item.size === size) && (!grind || item.grind === grind);
      });
      if (!target) return prevSaved;

      setCartState((prevCart) => {
        const idx = prevCart.findIndex((c) => {
          const cid = c.productId || c._id || c.id;
          return cid === productId && c.size === target.size && (c.grind || '') === (target.grind || '');
        });
        if (idx > -1) {
          const next = [...prevCart];
          next[idx] = {
            ...next[idx],
            quantity: (next[idx].quantity || 1) + (target.quantity || 1),
            itemTotal: next[idx].price * ((next[idx].quantity || 1) + (target.quantity || 1))
          };
          return next;
        }
        return [...prevCart, { ...target }];
      });

      return prevSaved.filter((item) => item !== target);
    });
    showSuccess('Moved back to cart');
  }, [showSuccess]);

  const removeSavedItem = useCallback((productId, size = null, grind = null) => {
    setSavedForLaterState((prevSaved) =>
      prevSaved.filter((item) => {
        const id = item.productId || item._id || item.id;
        return !(id === productId && (!size || item.size === size) && (!grind || item.grind === grind));
      })
    );
  }, []);

  const getCartTotal = useCallback(() => {
    return cart.reduce((total, item) => total + (item.price * item.quantity), 0);
  }, [cart]);

  const getCartItemCount = useCallback(() => {
    return cart.reduce((count, item) => count + item.quantity, 0);
  }, [cart]);

  const cartCount = getCartItemCount();

  const validateCartWithServer = useCallback(async (cartItems = cart) => {
    if (!cartItems || cartItems.length === 0) {
      return { isValid: true, hasIssues: false, items: [], subtotal: 0 };
    }

    try {
      const payload = cartItems.map(item => ({
        product: item.product || item.productId || item._id,
        size: item.size || 'Standard',
        price: item.price,
        quantity: item.quantity,
        name: item.name
      }));

      const res = await apiValidateCart(payload);
      if (res.data && res.data.success) {
        const validatedItems = res.data.items || [];

        // STRICT PURGE: Auto-remove any items that are out of stock or unavailable
        const outOfStockItems = validatedItems.filter(item => item.isOutOfStock || item.isUnavailable || item.availableStock <= 0);

        if (outOfStockItems.length > 0) {
          const removedIds = new Set(outOfStockItems.map(i => (i.product || i._id).toString()));

          setCartState(prevCart => {
            const cleanCart = prevCart.filter(item => !removedIds.has(item._id.toString()));
            return cleanCart;
          });

          outOfStockItems.forEach(oos => {
            showError(`"${oos.name}" is currently out of stock and has been automatically removed from your cart.`);
            // Alert admin of the out of stock occurrence
            import('../api/api').then(m => m.reportOutOfStock((oos.product || oos._id).toString())).catch(() => { });
          });
        }

        return res.data;
      }
      return { isValid: true, hasIssues: false, items: cartItems, subtotal: getCartTotal() };
    } catch (err) {
      console.warn('⚠️ Server cart validation non-blocking warning:', err.message);
      return { isValid: true, hasIssues: false, items: cartItems, subtotal: getCartTotal() };
    }
  }, [cart, getCartTotal, showError, token]);

  // ==================== UI METHODS ====================

  const openCart = useCallback(() => setIsCartOpen(true), []);
  const closeCart = useCallback(() => setIsCartOpen(false), []);
  const toggleCart = useCallback(() => setIsCartOpen(prev => !prev), []);

  const setMobileMenuOpenState = useCallback((isOpen) => {
    setMobileMenuOpen(isOpen);
    if (isOpen) {
      document.body.classList.add('menu-open');
    } else {
      document.body.classList.remove('menu-open');
    }
  }, []);

  // ==================== AUTH API METHODS ====================

  // Customer login
  const login = useCallback(async (credentials) => {
    setLoading(true);
    try {
      const response = await apiLogin(credentials);
      if (response.data.requires2FA) {
        setLoading(false);
        return response.data; // Return early without setting auth
      }

      const { user: userData, token: authToken } = response.data.data;

      if (!validateToken(authToken)) {
        throw new Error('Invalid token received from server');
      }

      const isPrivilegedAdmin = userData.userType === 'admin' || ['admin', 'super-admin', 'super_admin', 'owner', 'fulfillment_staff'].includes(userData.role);
      setAuth(userData, authToken, isPrivilegedAdmin ? 'admin' : 'customer');
      showSuccess('Login successful! Welcome back!');
      return response.data;
    } catch (error) {
      const errorMessage = error.response?.data?.message || 'Login failed';
      showError(errorMessage);
      throw error;
    } finally {
      setLoading(false);
    }
  }, [setAuth, validateToken, showSuccess, showError]);

  // Verify 2FA Login
  const verify2FA = useCallback(async (email, code) => {
    setLoading(true);
    try {
      const response = await API.post('/auth/customer/verify-2fa', { email, code });
      const { user: userData, token: authToken } = response.data.data;

      if (!validateToken(authToken)) throw new Error('Invalid token received');

      const isPrivilegedAdmin = userData.userType === 'admin' || ['admin', 'super-admin', 'super_admin', 'owner', 'fulfillment_staff'].includes(userData.role);
      setAuth(userData, authToken, isPrivilegedAdmin ? 'admin' : 'customer');
      showSuccess('Login successful!');
      return response.data;
    } catch (error) {
      showError(error.response?.data?.message || 'Verification failed');
      throw error;
    } finally {
      setLoading(false);
    }
  }, [setAuth, validateToken, showSuccess, showError]);

  // Verify Admin 2FA Login (supports Authenticator TOTP, Backup Code, and Email OTP)
  const verifyAdmin2FA = useCallback(async (emailOrOptions, maybeCode) => {
    setLoading(true);
    try {
      const payload = typeof emailOrOptions === 'object' && emailOrOptions !== null
        ? emailOrOptions
        : { email: emailOrOptions, code: maybeCode, mfaType: 'email' };

      const { email, code, mfaType = 'email', tempToken, useBackupCode = false } = payload;

      let response;
      if (mfaType === 'totp' && tempToken) {
        if (useBackupCode) {
          response = await API.post('/auth/2fa/verify-backup', { tempToken, backupCode: code });
        } else {
          response = await API.post('/auth/2fa/verify', { tempToken, code });
        }
      } else {
        response = await API.post(`/auth/${import.meta.env.VITE_ADMIN_PATH_SEGMENT || 'admin'}/verify-2fa`, { email, code });
      }

      const { user: userData, token: authToken } = response.data.data;

      if (!validateToken(authToken)) throw new Error('Invalid token received');

      setAuth(userData, authToken, 'admin');
      showSuccess(`Admin login successful! Welcome ${userData.role === 'super-admin' ? 'Super Admin' : 'Admin'}!`);
      return response.data;
    } catch (error) {
      showError(error.response?.data?.message || 'Verification failed');
      throw error;
    } finally {
      setLoading(false);
    }
  }, [setAuth, validateToken, showSuccess, showError]);

  // Confirm Password
  const confirmPassword = useCallback(async (password) => {
    try {
      const response = await apiVerifyPassword({ password });
      return response.data.success;
    } catch (error) {
      const msg = error.response?.data?.message || 'Incorrect password';
      showError(msg);
      return false;
    }
  }, [showError]);

  // Admin login
  const loginAdmin = useCallback(async (credentials) => {
    setLoading(true);
    try {
      const response = await apiLoginAdmin(credentials);

      // Handle 2FA
      if (response.data.requires2FA) {
        setLoading(false);
        return response.data; // Return early for UI to show code input
      }

      const { user: userData, token: authToken } = response.data.data;

      if (!validateToken(authToken)) {
        throw new Error('Invalid token received from server');
      }

      setAuth(userData, authToken, 'admin');
      showSuccess(`Admin login successful! Welcome ${userData.role === 'super-admin' ? 'Super Admin' : 'Admin'}!`);
      return response.data;
    } catch (error) {
      const errorMessage = error.response?.data?.message || 'Admin login failed';
      showError(errorMessage);
      throw error;
    } finally {
      setLoading(false);
    }
  }, [setAuth, validateToken, showSuccess, showError]);

  // Google login
  const loginWithGoogle = useCallback(async (googleData) => {
    setLoading(true);
    try {
      // Handle both standard credential (idToken) or custom accessToken
      const payload = googleData.credential
        ? { credential: googleData.credential }
        : { accessToken: googleData.access_token || googleData.accessToken };

      const response = await googleLogin(payload);

      // Handle 2FA (No token yet)
      if (response.data.requires2FA) {
        showInfo('Please check your email for the verification code.');
        return response.data;
      }

      const { user: userData, token: authToken } = response.data.data;

      if (!validateToken(authToken)) {
        throw new Error('Invalid token received from server');
      }

      const isPrivilegedAdmin = userData.userType === 'admin' || ['admin', 'super-admin', 'super_admin', 'owner', 'fulfillment_staff'].includes(userData.role);
      setAuth(userData, authToken, isPrivilegedAdmin ? 'admin' : 'customer');
      showSuccess(`Welcome ${userData.firstName}! Google login successful.`);
      return response.data;
    } catch (error) {
      console.error('❌ Google Login API Error:', {
        status: error.response?.status,
        message: error.response?.data?.message,
        error: error.response?.data
      });

      let errorMessage = error.response?.data?.message || 'Google login failed';

      // Check if the error is a HTML string (likely a 403 Forbidden from the server/WAF)
      if (typeof error.response?.data === 'string' && error.response.data.includes('<!DOCTYPE html>')) {
        errorMessage = 'Security Block: Your current domain might not be whitelisted. Please check CORS settings.';
      }

      showError(errorMessage);
      throw error;
    } finally {
      setLoading(false);
    }
  }, [setAuth, validateToken, showSuccess, showError, showInfo]);

  // Customer registration
  const register = useCallback(async (userData) => {
    setLoading(true);
    try {
      const customerData = { ...userData, userType: 'customer' };
      const response = await API.post('/auth/customer/register', customerData);
      if (response.data?.success) {
        cartHydratedRef.current = false;
        setCartState([]);
      }
      showSuccess('Registration successful! Please check your email for verification.');
      return response.data;
    } catch (error) {
      const errorMessage = error.response?.data?.message || 'Registration failed';
      showError(errorMessage);
      throw error;
    } finally {
      setLoading(false);
    }
  }, [showSuccess, showError]);

  // Verify email (Registration)
  const verifyEmail = useCallback(async (email, code) => {
    setLoading(true);
    try {
      const response = await API.post('/auth/verify-email', { 
        email: email ? String(email).trim().toLowerCase() : '', 
        code: String(code || '').trim() 
      });
      const rawData = response.data?.data || {};
      const userData = rawData.user || rawData;
      const authToken = rawData.token || response.data?.token;

      if (!validateToken(authToken)) throw new Error('Invalid token received');

      const isPrivilegedAdmin = (userData.userType === 'admin') || ['admin', 'super-admin', 'super_admin', 'owner', 'fulfillment_staff'].includes(userData.role);
      setAuth(userData, authToken, isPrivilegedAdmin ? 'admin' : 'customer');
      showSuccess('Email verified! You are now logged in.');
      return response.data;
    } catch (error) {
      const errorMessage = error.response?.data?.message || error.message || 'Verification failed';
      showError(errorMessage);
      throw error;
    } finally {
      setLoading(false);
    }
  }, [setAuth, validateToken, showSuccess, showError]);

  // Alias for backward compatibility or specific use cases
  const loginCustomer = login;

  // Logout
  const logout = useCallback(async () => {
    try {
      await API.post('/auth/logout');
    } catch (error) {
      console.error('Logout API call failed:', error);
    } finally {
      clearAuth();
      setCartState([]);
      showInfo('Logged out successfully');
    }
  }, [clearAuth, showInfo]);

  // ==================== USER DATA METHODS ====================

  // Update Profile
  const updateUserProfile = useCallback(async (profileData) => {
    setLoading(true);
    try {
      const response = await apiUpdateProfile(profileData);
      const updatedUser = response.data.data;

      setUser(prev => ({ ...prev, ...updatedUser }));

      // Update role-isolated local storage
      const storageKey = userType === 'admin' ? 'admin_auth' : 'customer_auth';
      const storedAuth = JSON.parse(localStorage.getItem(storageKey) || '{}');
      if (storedAuth.user) {
        localStorage.setItem(storageKey, JSON.stringify({
          ...storedAuth,
          user: { ...storedAuth.user, ...updatedUser }
        }));
      }

      showSuccess('Profile updated successfully!');
      return response.data;
    } catch (error) {
      const errorMessage = error.response?.data?.message || 'Failed to update profile';
      showError(errorMessage);
      throw error;
    } finally {
      setLoading(false);
    }
  }, [showSuccess, showError]);

  // Sync user addresses in memory and local storage
  const updateUserAddresses = useCallback((newAddresses) => {
    setUser(prev => {
      if (!prev) return prev;
      const def = (newAddresses || []).find(a => a.isDefault) || (newAddresses && newAddresses[0]);
      const newShipping = def ? {
        address: def.address || '',
        city: def.city || '',
        county: def.county || '',
        town: def.town || '',
        zip: def.zip || '',
        country: def.country || 'Kenya',
        landmark: def.landmark || '',
        phone: def.phone || prev.phone || ''
      } : prev.shippingInfo;
      const updated = { ...prev, addresses: newAddresses || [], shippingInfo: newShipping };
      try {
        const storageKey = userType === 'admin' ? 'admin_auth' : 'customer_auth';
        const storedAuth = JSON.parse(localStorage.getItem(storageKey) || '{}');
        if (storedAuth.user) {
          localStorage.setItem(storageKey, JSON.stringify({
            ...storedAuth,
            user: { ...storedAuth.user, ...updated }
          }));
        }
      } catch (_) { }
      return updated;
    });
  }, []);

  // Change Password
  const changeUserPassword = useCallback(async (passwordData) => {
    setLoading(true);
    try {
      const response = await apiChangePassword(passwordData);
      showSuccess('Password changed successfully!');
      setUser(prev => prev ? ({ ...prev, passwordChangedAt: new Date().toISOString(), allowPasswordChangeOverride: false }) : null);
      return response.data;
    } catch (error) {
      const errorMessage = error.response?.data?.message || 'Failed to change password';
      showError(errorMessage);
      throw error;
    } finally {
      setLoading(false);
    }
  }, [showSuccess, showError]);

  // Delete Account
  const deleteAccount = useCallback(async (password) => {
    setLoading(true);
    try {
      const response = await apiDeleteAccount({ password });
      showSuccess('Account deleted successfully. We are sorry to see you go!');
      logout(); // Logout after deletion
      return response.data;
    } catch (error) {
      const errorMessage = error.response?.data?.message || 'Failed to delete account';
      showError(errorMessage);
      throw error;
    } finally {
      setLoading(false);
    }
  }, [showSuccess, showError, logout]);

  // ==================== ROLE CHECKS ====================

  const isAdmin = userType === 'admin' || ['admin', 'super-admin', 'super_admin', 'owner', 'fulfillment_staff'].includes(user?.role);
  const isSuperAdmin = user?.role === 'super-admin' || user?.role === 'super_admin';
  const isCustomer = !!user; // Every authenticated user has customer store & purchasing capabilities
  const isAuthenticated = !!user && !!token;

    // Polling for Real-time Order Updates (only after auth bootstrap completes for customer sessions)
  useEffect(() => {
    if (authLoading || !isAuthenticated || isAdmin) return undefined;

    let interval;
    let cancelled = false;
    const knownStatusRef = {};

    const checkOrders = async () => {
      if (cancelled || !tokenStore.get()) return;
      try {
        // Fetch latest 5 orders to check for updates
        const response = await getMyOrders({ page: 1, limit: 5 });
        const recentOrders = response.data?.orders || [];

        let hasUpdates = false;

        recentOrders.forEach(order => {
          const orderStateHash = `${order.status}|${order.fulfillmentStatus}|${order.paymentStatus}`;
          const lastState = knownStatusRef[order._id];

          if (lastState && lastState !== orderStateHash) {
            const AudioContext = window.AudioContext || window.webkitAudioContext;
            if (AudioContext) {
              const ctx = new AudioContext();
              const osc = ctx.createOscillator();
              const gain = ctx.createGain();
              osc.connect(gain);
              gain.connect(ctx.destination);
              osc.type = 'sine';
              osc.frequency.setValueAtTime(600, ctx.currentTime);
              osc.frequency.exponentialRampToValueAtTime(1000, ctx.currentTime + 0.1);
              gain.gain.setValueAtTime(0.1, ctx.currentTime);
              gain.gain.exponentialRampToValueAtTime(0.01, ctx.currentTime + 0.5);
              osc.start();
              osc.stop(ctx.currentTime + 0.5);
            }

            const displayStatus = order.fulfillmentStatus !== 'unfulfilled'
              ? order.fulfillmentStatus.toUpperCase()
              : order.status.toUpperCase();

            showInfo(`Update: Order #${order.orderNumber} is now ${displayStatus}`);
            hasUpdates = true;
          }

          knownStatusRef[order._id] = orderStateHash;
        });

        if (hasUpdates) {
          setOrderRefreshTrigger(prev => prev + 1);
        }
      } catch (error) {
        if (error?.response?.status === 401 || error?.response?.status === 403) {
          if (interval) clearInterval(interval);
        }
      }
    };

    checkOrders();
    interval = setInterval(checkOrders, 15000);

    return () => {
      cancelled = true;
      if (interval) clearInterval(interval);
    };
  }, [authLoading, isAuthenticated, isAdmin, showInfo]);

  // Fetch My Orders
  const fetchUserOrders = useCallback(async (page = 1, limit = 10) => {
    try {
      const response = await getMyOrders({ page, limit });
      return response.data;
    } catch (error) {
      console.error('Fetch orders error:', error);
      // Don't show error toast on fetch failure to avoid spamming
      throw error;
    }
  }, []);

  const refreshOrders = useCallback(() => {
    setOrderRefreshTrigger(prev => prev + 1);
  }, []);

  // ==================== ADMIN DATA FETCHING METHODS ====================

  const fetchDashboardStats = useCallback(async (timeframe = '30d') => {
    try {
      const response = await getDashboardStats({ timeframe });
      return response.data;
    } catch (error) {
      console.error('Dashboard stats error:', error);
      showError('Failed to fetch dashboard statistics');
      throw error;
    }
  }, [showError]);

  const fetchSalesAnalytics = useCallback(async (period = '30d') => {
    try {
      const response = await getSalesAnalytics({ period });
      return response.data;
    } catch (error) {
      console.error('Sales analytics error:', error);
      showError('Failed to fetch sales analytics');
      throw error;
    }
  }, [showError]);

  const fetchAdminUsers = useCallback(async (params = {}) => {
    try {
      const response = await getAdminUsers(params);
      return response.data;
    } catch (error) {
      console.error('Admin users fetch error:', error);
      showError('Failed to fetch users');
      throw error;
    }
  }, [showError]);

  const updateUserRole = useCallback(async (id, role) => {
    try {
      const response = await apiUpdateUserRole(id, role);
      showSuccess('User role updated successfully');
      return response.data;
    } catch (error) {
      showError(error.response?.data?.message || 'Failed to update user role');
      throw error;
    }
  }, [showSuccess, showError]);

  const deleteUser = useCallback(async (id) => {
    try {
      const response = await apiDeleteUser(id);
      showSuccess('User deleted successfully');
      return response.data;
    } catch (error) {
      showError(error.response?.data?.message || 'Failed to delete user');
      throw error;
    }
  }, [showSuccess, showError]);

  const unlockAccount = useCallback(async (id) => {
    try {
      const response = await apiUnlockUser(id);
      showSuccess('Account unlocked successfully');
      return response.data;
    } catch (error) {
      showError(error.response?.data?.message || 'Failed to unlock account');
      throw error;
    }
  }, [showSuccess, showError]);

  const resetUserSecurity = useCallback(async (userId, type, password) => {
    try {
      const response = await apiResetUserSecurity(userId, type, password);
      showSuccess(response.data?.message || 'Security reset successful');
      return response.data;
    } catch (error) {
      showError(error.response?.data?.message || 'Failed to reset security');
      throw error;
    }
  }, [showSuccess, showError]);

  const generateAdminPasswordReset = useCallback(async (userId) => {
    try {
      const response = await apiGenerateUserPasswordReset(userId);
      showSuccess(response.data?.message || 'Password reset link & code generated');
      return response.data;
    } catch (error) {
      showError(error.response?.data?.message || 'Failed to generate password reset');
      throw error;
    }
  }, [showSuccess, showError]);

  const togglePasswordUnlock = useCallback(async (userId, payload = {}) => {
    try {
      const response = await apiUnlockCustomerPassword(userId, payload);
      showSuccess(response.data?.message || 'Password policy updated');
      return response.data;
    } catch (error) {
      showError(error.response?.data?.message || 'Failed to update password policy');
      throw error;
    }
  }, [showSuccess, showError]);

  const fetchAdminOrders = useCallback(async (params = {}) => {
    try {
      const response = await getAdminOrders(params);
      return response.data;
    } catch (error) {
      console.error('Admin orders fetch error:', error);
      showError('Failed to fetch orders');
      throw error;
    }
  }, [showError]);

  const fetchAdminProducts = useCallback(async (params = {}) => {
    try {
      const response = await getAdminProducts(params);
      return response.data;
    } catch (error) {
      console.error('Admin products fetch error:', error);
      showError('Failed to fetch products');
      throw error;
    }
  }, [showError]);

  const fetchAbandonedCheckouts = useCallback(async () => {
    try {
      const response = await apiGetAbandoned();
      return response.data;
    } catch (error) {
      console.error('Fetch abandoned error:', error);
      throw error;
    }
  }, []);

  const logAbandonedCheckout = useCallback(async (data) => {
    try {
      await apiLogAbandoned(data);
    } catch (error) {
      console.error('Log abandoned error:', error);
    }
  }, []);

  // ==================== AUTH INITIALIZATION ====================

  // Fetch Public Settings
  const fetchPublicSettings = useCallback(async () => {
    try {
      const response = await getPublicSettings();
      if (response.data.success) {
        setPublicSettings(response.data.data);
        try {
          const serialized = JSON.stringify(response.data.data);
          localStorage.setItem('rerendet_cached_settings', serialized);
          sessionStorage.setItem('rerendet_cached_settings', serialized);
        } catch (e) {
          // ignore quota limits
        }
        // If settings say enabled, make sure global state matches
        if (response.data.data.maintenance?.enabled) {
          setGlobalMaintenance(true);
        } else {
          setGlobalMaintenance(false);
        }
      }
    } catch (error) {
      if (error.response?.status === 503) {
        setGlobalMaintenance(true);
        setPublicSettings({
          maintenance: { enabled: true, message: error.response.data?.message }
        });
      } else {
        setPublicSettings(prev => prev || {
          maintenance: { enabled: false }
        });
      }
    } finally {
      setSettingsLoading(false);
    }
  }, []);

  // Listen for session expiration events from API layer to cleanly log out
  useEffect(() => {
    const handleAuthExpired = (event) => {
      const expiredScope = event?.detail?.scope;
      const isAdminRoute = typeof window !== 'undefined' && window.location.pathname.startsWith('/admin');

      if (expiredScope && ((isAdminRoute && expiredScope === 'customer') || (!isAdminRoute && expiredScope === 'admin'))) {
        return;
      }

      const roleToClear = isAdminRoute ? 'admin' : 'customer';
      clearAuth(roleToClear, false);

      // Only notify/prompt login if session expired during active usage after boot
      if (hasBootstrappedRef.current) {
        showWarning('Your session has expired. Please log in again.');
        if (!isAdminRoute) {
          setShowAuthModal(true);
          setAuthView('login');
        }
      }
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('auth-expired', handleAuthExpired);
    }
    return () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('auth-expired', handleAuthExpired);
      }
    };
  }, [clearAuth, showWarning]);

  // Ref to track if initialization has already run
  const hasInitialized = useRef(false);

  // Multi-tab synchronization across browser tabs/windows (role-isolated)
  useEffect(() => {
    let bc;
    try {
      if (typeof window !== 'undefined' && 'BroadcastChannel' in window) {
        bc = new BroadcastChannel('rerendet_auth_sync');
        bc.onmessage = (event) => {
          if (!event.data) return;
          const isAdminRoute = typeof window !== 'undefined' && window.location.pathname.startsWith('/admin');

          if (event.data.type === 'LOGOUT') {
            const logoutRole = event.data.role;
            if (!logoutRole || (isAdminRoute && logoutRole === 'admin') || (!isAdminRoute && logoutRole === 'customer')) {
              clearAuth(logoutRole, true);
            }
          } else if (event.data.type === 'LOGIN' && event.data.user) {
            const loginRole = event.data.role;
            if ((isAdminRoute && loginRole === 'admin') || (!isAdminRoute && loginRole === 'customer')) {
              setAuth(event.data.user, event.data.token, event.data.role, true);
            }
          }
        };
      }
    } catch (e) {
      // BroadcastChannel unavailable
    }

    return () => {
      if (bc) bc.close();
    };
  }, [clearAuth, setAuth]);

  // Initialize auth & public settings in parallel
  useEffect(() => {
    let isMounted = true;

    const initializeAuth = async () => {
      if (hasInitialized.current) return;
      hasInitialized.current = true;

      const isAdminRoute = typeof window !== 'undefined' && window.location.pathname.startsWith('/admin');
      const authScope = isAdminRoute ? 'admin' : 'customer';

      try {
        setAuthLoading(true);

        const [, refreshResult] = await Promise.all([
          fetchPublicSettings(),
          silentRefreshSession(authScope, { silentCheck: true }).catch(() => ({ authenticated: false }))
        ]);

        if (isMounted) {
          if (refreshResult?.authenticated && refreshResult.token && refreshResult.user) {
            const userData = refreshResult.user;
            const refreshedIsAdmin = isAdminAccount(userData);
            if (!isAdminRoute && refreshedIsAdmin) {
              clearAuth('customer', true);
            } else {
              setAuth(userData, refreshResult.token, refreshedIsAdmin ? 'admin' : 'customer', true);
            }
          } else {
            // Only retain local session if we hold an unexpired scoped JWT
            const currentToken = tokenStore.get(authScope);
            if (!isJwtUnexpired(currentToken)) {
              clearAuth(authScope, true);
            }
          }
        }

        // Initialize cart from localStorage if empty
        const storedCart = localStorage.getItem('cart');
        if (storedCart) {
          try {
            const parsedCart = JSON.parse(storedCart);
            if (Array.isArray(parsedCart) && isMounted) {
              setCartState(prev => {
                if (prev && prev.length > 0) return prev;
                return parsedCart.filter(item => !isProductOutOfStock(item));
              });
            }
          } catch (e) {
            if (isMounted) setCartState([]);
          }
        }
      } catch (error) {
        console.error('Initialization error:', error);
      } finally {
        hasBootstrappedRef.current = true;
        setAuthLoading(false);
        setSettingsLoading(false);
      }
    };

    initializeAuth();

    return () => {
      isMounted = false;
    };
  }, [clearAuth, setAuth, fetchPublicSettings]);

  useEffect(() => {
    try {
      localStorage.setItem('cart', JSON.stringify(cart));
      localStorage.setItem('savedForLater', JSON.stringify(savedForLater));
    } catch (error) {
      console.error('Error saving cart to localStorage:', error);
    }

    if (!cartHydratedRef.current || isAdmin) return undefined;
    const timer = setTimeout(async () => {
      try {
        const response = await apiSyncCart({
          items: cart.map(item => ({
            productId: item.productId || item._id,
            qty: item.quantity,
            size: item.size,
            grind: item.grind
          })),
          savedForLater: savedForLater.map(item => ({
            productId: item.productId || item._id,
            qty: item.quantity || 1,
            size: item.size,
            grind: item.grind
          }))
        });
        const savedItems = response.data?.data?.items || [];
        const savedCart = formatServerCart(savedItems);
        const signature = items => JSON.stringify(items.map(item => [
          item._id,
          item.size,
          item.grind || '',
          item.quantity,
          item.price,
          item.availableStock
        ]));
        // Safe guard: only update if server returns items or if local cart was intentionally cleared
        if (savedCart.length > 0 || cart.length === 0) {
          if (signature(savedCart) !== signature(cart)) {
            setCartState(savedCart);
          }
        }
      } catch (error) {
        console.error('Cart synchronization failed:', error);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [cart, savedForLater, formatServerCart, isAdmin]);

  useEffect(() => {
    if (authLoading || isAdmin) return undefined;
    let active = true;
    const localCart = cart;
    const localSaved = savedForLater;

    const loadCart = async () => {
      try {
        const response = await apiGetCart();
        const serverItems = response.data?.data?.items || [];
        const serverSaved = response.data?.data?.savedForLater || [];
        if (serverItems.length > 0) {
          if (active) {
            setCartState(formatServerCart(serverItems));
            if (serverSaved.length > 0 || localSaved.length === 0) {
              setSavedForLaterState(formatServerCart(serverSaved));
            }
          }
        } else if (localCart.length > 0) {
          const synced = await apiSyncCart({
            items: localCart.map(item => ({
              productId: item.productId || item._id,
              qty: item.quantity,
              size: item.size,
              grind: item.grind
            })),
            savedForLater: localSaved.map(item => ({
              productId: item.productId || item._id,
              qty: item.quantity || 1,
              size: item.size,
              grind: item.grind
            }))
          });
          if (active && synced.data?.data?.items?.length > 0) {
            setCartState(formatServerCart(synced.data.data.items));
            setSavedForLaterState(formatServerCart(synced.data?.data?.savedForLater || []));
          }
        }
      } catch (error) {
        console.warn('Cart initialization notice:', error?.message);
        if (active && localCart.length === 0) {
          try {
            const fallback = await api.get('/api/cart');
            setCartState(formatServerCart(fallback.data?.data?.items || []));
            setSavedForLaterState(formatServerCart(fallback.data?.data?.savedForLater || []));
          } catch {
            // keep safe state
          }
        }
      } finally {
        if (active) cartHydratedRef.current = true;
      }
    };

    loadCart();
    return () => {
      active = false;
    };
  }, [authLoading, isAdmin, user?._id, formatServerCart]);



  // ==================== CONTEXT VALUE ====================

  const contextValue = useMemo(() => ({
    // Auth state
    user,
    token,
    userType,
    loading,
    authLoading,
    isAuthenticated,
    isAdmin,
    isSuperAdmin,
    isCustomer,
    isLocked,
    sessionSecondsLeft,
    unlockSession,

    // Notification system
    notifications,
    addNotification,
    removeNotification,
    clearNotifications,
    showSuccess,
    showError,
    showWarning,
    showInfo,

    // Alert system (backward compatibility)
    alert,
    showAlert,
    hideAlert,
    showNotification, // Alias for backward compatibility

    // Auth methods
    login,
    loginCustomer,
    verify2FA,
    verifyAdmin2FA,
    loginAdmin,
    loginWithGoogle,
    register,
    verifyEmail,
    logout,
    clearAuth,
    updateUserProfile,
    confirmPassword,
    changeUserPassword,
    updateUserAddresses,
    deleteAccount,
    fetchUserOrders,

    // Admin data methods
    fetchDashboardStats,
    fetchSalesAnalytics,
    fetchAdminUsers,
    updateUserRole,
    deleteUser,
    unlockAccount,
    resetUserSecurity,
    generateAdminPasswordReset,
    togglePasswordUnlock,
    fetchAdminOrders,
    fetchAdminProducts,

    // Cart state
    cart,
    savedForLater,
    isCartOpen,
    cartCount,
    mobileMenuOpen,

    // Cart methods
    addToCart,
    removeFromCart,
    updateCartQuantity,
    saveForLater,
    moveToCart,
    removeSavedItem,
    clearCart,
    getCartTotal,
    getCartItemCount,
    validateCartWithServer,

    // UI methods
    openCart,
    closeCart,
    toggleCart,
    setIsCartOpen,
    setMobileMenuOpen: setMobileMenuOpenState,
    showAuthModal,
    setShowAuthModal,
    authView,
    setAuthView,
    publicSettings,
    settingsLoading,
    fetchPublicSettings,
    globalMaintenance,
    setGlobalMaintenance,
    orderRefreshTrigger,
    refreshOrders,
    fetchAbandonedCheckouts,
    logAbandonedCheckout
  }), [
    user, token, userType, loading, authLoading, isAuthenticated, isAdmin, isSuperAdmin, isCustomer, isLocked, sessionSecondsLeft,
    notifications, alert,
    cart, savedForLater, isCartOpen, cartCount, mobileMenuOpen,
    showAuthModal, authView,
    addNotification, removeNotification, clearNotifications, showSuccess, showError, showWarning, showInfo,
    showAlert, hideAlert,
    login, loginWithGoogle, loginAdmin, verifyAdmin2FA, register, logout, clearAuth, unlockSession,
    updateUserProfile, updateUserAddresses, changeUserPassword, deleteAccount, fetchUserOrders,
    addToCart, removeFromCart, updateCartQuantity, saveForLater, moveToCart, removeSavedItem, clearCart, getCartTotal, getCartItemCount, validateCartWithServer,
    openCart, closeCart, toggleCart, setMobileMenuOpenState,
    fetchDashboardStats, fetchSalesAnalytics, fetchAdminUsers, updateUserRole, deleteUser, unlockAccount, resetUserSecurity, togglePasswordUnlock, fetchAdminOrders, fetchAdminProducts,
    publicSettings, settingsLoading, fetchPublicSettings, globalMaintenance,
    orderRefreshTrigger, refreshOrders,
    fetchAbandonedCheckouts,
    logAbandonedCheckout
  ]);

  return (
    <AppContext.Provider value={contextValue}>
      {children}
    </AppContext.Provider>
  );
}