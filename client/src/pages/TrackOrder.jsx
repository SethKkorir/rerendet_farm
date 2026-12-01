// src/pages/TrackOrder.jsx — Direct Highland Coffee Journey Tracker (Clean & Simple Tracking Code Lookup)
import React, { useState, useEffect, useContext } from 'react';
import { useNavigate, useLocation, Link } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import {
  FaArrowRight,
  FaArrowLeft,
  FaCoffee,
  FaTruck,
  FaClock,
  FaCheckCircle,
  FaWhatsapp,
  FaQuestionCircle,
  FaUserCheck,
  FaCheck
} from 'react-icons/fa';
import { AppContext } from '../context/AppContext';
import { getAdminWhatsAppNumber } from '../utils/whatsappHelper';
import { saveRecentOrder } from '../utils/recentOrdersHelper';
import './TrackOrder.css';

const getStatusBadge = (status, fulfillmentStatus) => {
  const s = String(status || '').toLowerCase();
  const f = String(fulfillmentStatus || '').toLowerCase();

  if (f === 'delivered' || s === 'delivered') {
    return { label: 'Delivered', className: 'status-delivered', icon: <FaCheckCircle /> };
  }
  if (f === 'shipped' || s === 'shipped') {
    return { label: 'Out for Delivery', className: 'status-shipped', icon: <FaTruck /> };
  }
  if (f === 'processing' || f === 'packed') {
    return { label: 'Roasting & Packaging', className: 'status-processing', icon: <FaCoffee /> };
  }
  if (s === 'paid' || s === 'confirmed') {
    return { label: '✓ Payment Confirmed', className: 'status-delivered', icon: <FaCheckCircle /> };
  }
  return { label: 'Order Placed & Reserved', className: 'status-pending', icon: <FaClock /> };
};

const getStageIndex = (status, fulfillmentStatus) => {
  const s = String(status || '').toLowerCase();
  const f = String(fulfillmentStatus || '').toLowerCase();

  if (f === 'delivered' || s === 'delivered') return 4;
  if (f === 'shipped' || s === 'shipped') return 3;
  if (f === 'processing' || f === 'packed') return 2;
  if (s === 'paid' || s === 'confirmed') return 1;
  return 0; // Order placed
};

const STAGES = [
  { label: 'Order Placed', desc: 'Received at Roastery' },
  { label: 'Payment Confirmed', desc: 'M-Pesa Verified' },
  { label: 'Roasting & Packed', desc: 'Highland Batch' },
  { label: 'Dispatched', desc: 'On The Way' },
  { label: 'Delivered', desc: 'Doorstep' }
];

const TrackOrder = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { showNotification, publicSettings, user } = useContext(AppContext);

  const [trackingCode, setTrackingCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [orderResult, setOrderResult] = useState(null);
  const [lastSearched, setLastSearched] = useState('');
  const [showHelper, setShowHelper] = useState(false);

  const adminWhatsApp = getAdminWhatsAppNumber(publicSettings);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const codeParam = params.get('code') || params.get('trackingNumber') || params.get('trackingCode') || location.state?.trackingNumber;

    if (codeParam) {
      const clean = String(codeParam).replace(/^#/, '').trim();
      setTrackingCode(clean);
      performTrackingLookup(clean);
    }
  }, [location.search, location.state]);

  const goToLiveTracking = (codeOrNum, token = '') => {
    const cleanCode = String(codeOrNum).replace(/^#/, '').trim().toUpperCase();
    const qs = new URLSearchParams();
    if (token) qs.set('token', token);
    const queryStr = qs.toString() ? `?${qs.toString()}` : '';

    navigate(`/track-order/${encodeURIComponent(cleanCode)}${queryStr}`, {
      state: {
        trackingNumber: cleanCode,
        accessToken: token
      }
    });
  };

  const performTrackingLookup = async (code) => {
    const cleanCode = String(code).replace(/^#/, '').trim().toUpperCase();
    if (!cleanCode || cleanCode.length < 3) {
      showNotification('Please enter a valid tracking code', 'warning');
      return;
    }

    setLoading(true);
    setOrderResult(null);
    setLastSearched(cleanCode);

    try {
      const res = await fetch(`/api/orders/track/by-code/${encodeURIComponent(cleanCode)}`, {
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' }
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        showNotification(data.message || 'Tracking code not found. Please verify and try again.', 'error');
        setOrderResult('none');
        return;
      }
      if (data.order) {
        setOrderResult(data.order);
        saveRecentOrder(data.order);
      } else {
        setOrderResult('none');
      }
    } catch {
      showNotification('Network error looking up tracking code. Please try again.', 'error');
      setOrderResult('none');
    } finally {
      setLoading(false);
    }
  };

  const handleSearchSubmit = (e) => {
    e?.preventDefault();
    const clean = trackingCode.trim();
    if (!clean) {
      showNotification('Please enter your tracking code', 'warning');
      return;
    }
    performTrackingLookup(clean);
  };

  return (
    <div className="track-order-page">
      {/* Top Bar Navigation */}
      <div className="track-top-bar">
        <Link to="/" className="track-back-home-btn" title="Return to store homepage">
          <FaArrowLeft className="track-back-arrow" />
          <span>Back to Home</span>
        </Link>

        <a
          href={`https://wa.me/${adminWhatsApp}?text=${encodeURIComponent('Hi Rerendet Farm, please help me track my coffee order.')}`}
          target="_blank"
          rel="noopener noreferrer"
          className="track-support-pill"
          title="Direct WhatsApp Support"
        >
          <FaWhatsapp className="track-support-icon" />
          <span>Need Help? Roastery WhatsApp</span>
        </a>
      </div>

      <div className="track-hero">
        <div className="track-container">
          <motion.div
            className="track-card"
            initial={{ opacity: 0, y: 16 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.4, ease: [0.16, 1, 0.3, 1] }}
          >
            {/* Clean Header */}
            <div className="track-card-header">
              <h1 className="track-title">Track Your Order</h1>
              <p className="track-subtitle">
                Enter your tracking code to view the live roast stage and doorstep delivery progress.
              </p>
            </div>

            {/* Clean, Simple Tracking Code Input Form */}
            <form onSubmit={handleSearchSubmit} className="track-form-clean">
              <div className="track-input-group">
                <input
                  id="track-code-input"
                  type="text"
                  className="track-input-clean"
                  placeholder="Enter tracking code (e.g. 6423)"
                  value={trackingCode}
                  onChange={(e) => setTrackingCode(e.target.value)}
                  required
                  autoComplete="off"
                  autoFocus
                  spellCheck="false"
                />
                <button
                  type="submit"
                  disabled={loading || !trackingCode.trim()}
                  className="track-btn-clean"
                >
                  {loading ? (
                    <div className="track-mini-spinner" />
                  ) : (
                    <>
                      <span>Track Order</span>
                      <FaArrowRight />
                    </>
                  )}
                </button>
              </div>
            </form>

            {/* Results Display */}
            <AnimatePresence>
              {orderResult && (
                <motion.div
                  className="track-results-wrap"
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: 'auto' }}
                  exit={{ opacity: 0, height: 0 }}
                >
                  {orderResult === 'none' ? (
                    <div className="track-empty-results">
                      <p>No order found matching tracking code <strong>{lastSearched}</strong>.</p>
                      <p className="track-empty-sub">
                        Please check your tracking code, or chat with our roastery desk to locate your roast:
                      </p>
                      <a
                        href={`https://wa.me/${adminWhatsApp}?text=${encodeURIComponent(`Hi Rerendet Farm, I'm checking tracking code ${lastSearched} and need help tracking it.`)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="track-empty-wa-btn"
                      >
                        <FaWhatsapp /> Chat with Roastery Desk
                      </a>
                    </div>
                  ) : (
                    <div className="track-results-list">
                      {(() => {
                        const ord = orderResult;
                        const badge = getStatusBadge(ord.status, ord.fulfillmentStatus);
                        const currentStageIdx = getStageIndex(ord.status, ord.fulfillmentStatus);
                        const displayCode = ord.trackingNumber || ord.orderNumber;

                        return (
                          <div className="track-unified-card">
                            <div className="track-unified-top">
                              <div>
                                <span className="track-unified-num">Tracking #{displayCode}</span>
                                {ord.createdAt && (
                                  <span className="track-unified-date">
                                    {' · '}{new Date(ord.createdAt).toLocaleDateString('en-KE', { month: 'short', day: 'numeric', year: 'numeric' })}
                                  </span>
                                )}
                              </div>
                              <span className={`track-status-pill small ${badge.className}`}>
                                {badge.icon}
                                <span>{badge.label}</span>
                              </span>
                            </div>

                            {/* Visual Progress Steps: Where has it reached */}
                            <div className="track-mini-timeline">
                              {STAGES.map((stg, idx) => {
                                const isDone = idx < currentStageIdx;
                                const isCurrent = idx === currentStageIdx;
                                return (
                                  <div
                                    key={stg.label}
                                    className={`track-mini-step ${isDone ? 'step-done' : ''} ${isCurrent ? 'step-current' : ''}`}
                                  >
                                    <div className="track-mini-dot">
                                      {isDone ? <FaCheck /> : idx + 1}
                                    </div>
                                    <span className="track-mini-label">{stg.label}</span>
                                  </div>
                                );
                              })}
                            </div>

                            <div className="track-unified-bottom">
                              <div className="track-unified-item-meta">
                                <span className="track-item-title">{ord.firstItemName}</span>
                                {ord.hasAdditionalItems && <span className="track-item-more"> + more items</span>}
                                <span className="track-item-price"> · KES {Number(ord.total || 0).toLocaleString()}</span>
                              </div>

                              <button
                                type="button"
                                className="track-live-btn"
                                onClick={() => goToLiveTracking(displayCode)}
                              >
                                <span>Live Dispatch Status</span>
                                <FaArrowRight />
                              </button>
                            </div>
                          </div>
                        );
                      })()}
                    </div>
                  )}
                </motion.div>
              )}
            </AnimatePresence>

            {/* Helper: Where do I find my tracking code? */}
            <div className="track-helper-toggle">
              <button
                type="button"
                className="track-helper-link"
                onClick={() => setShowHelper(!showHelper)}
              >
                <FaQuestionCircle />
                <span>Where can I find my tracking code?</span>
              </button>

              <AnimatePresence>
                {showHelper && (
                  <motion.div
                    className="track-helper-drawer"
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    exit={{ opacity: 0, height: 0 }}
                  >
                    <div className="track-helper-grid">
                      <div className="track-helper-item">
                        <div className="track-helper-icon-box">✉️</div>
                        <h4>Email Confirmation</h4>
                        <p>Your unique tracking code was sent in your order confirmation email and checkout receipt.</p>
                      </div>
                      <a
                        href={`https://wa.me/${adminWhatsApp}?text=${encodeURIComponent('Hi Rerendet Farm, please help me find my order tracking code.')}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="track-helper-item track-helper-link"
                        title="Chat with Bomet Roastery Desk on WhatsApp"
                      >
                        <div className="track-helper-icon-box" style={{ color: '#25D366' }}>
                          <FaWhatsapp />
                        </div>
                        <h4>Roastery WhatsApp ↗</h4>
                        <p>Message our Bomet roastery desk directly and we will look up your tracking code in seconds.</p>
                      </a>
                    </div>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>

            {/* Logged in shortcut */}
            {user && (
              <div className="track-user-banner">
                <FaUserCheck className="track-user-icon" />
                <div className="track-user-text">
                  <span>Logged in as <strong>{user.firstName || user.email}</strong></span>
                  <Link to="/account?tab=orders" className="track-user-link">
                    View all past orders in Account Portal →
                  </Link>
                </div>
              </div>
            )}
          </motion.div>
        </div>
      </div>

      {/* Ambient Glows */}
      <div className="track-bg-glow track-glow-top" />
      <div className="track-bg-glow track-glow-bottom" />
    </div>
  );
};

export default TrackOrder;
