// client/src/components/Account/OverviewTab.jsx — Minimalist Editorial Member Overview
import React, { useMemo, useState, useContext } from 'react';
import { useNavigate } from 'react-router-dom';
import { AppContext } from '../../context/AppContext';
import {
  FaShoppingBag, FaShieldAlt, FaClock, FaCheck, FaArrowRight,
  FaReceipt, FaTruck, FaExternalLinkAlt
} from 'react-icons/fa';
import './OrdersTab.css';

/* ── Check if Order is Paid ── */
const isOrderPaid = (order) => {
  if (!order) return false;
  return (
    order.paymentStatus === 'paid' ||
    order.status === 'paid' ||
    order.orderStatus === 'fulfilled' ||
    (order.totalPaid && order.total && order.totalPaid >= order.total)
  );
};

/* ── Clean Quiet Status Meta Resolver ── */
const getOrderStatusMeta = (order) => {
  const isCancelled = order.status === 'cancelled' || order.orderStatus === 'cancelled';
  const isDelivered = order.fulfillmentStatus === 'delivered';
  const isShipped = order.fulfillmentStatus === 'shipped';
  const paid = isOrderPaid(order);
  const isReported = order.paymentStatus === 'payment_reported' || order.paymentReporting?.reported;

  if (isCancelled) {
    return { dotColor: '#9CA3AF', label: 'Cancelled' };
  }
  if (isDelivered) {
    return { dotColor: '#16A34A', label: 'Delivered' };
  }
  if (isShipped) {
    return { dotColor: '#D97706', label: 'Out for delivery' };
  }
  if (order.fulfillmentStatus === 'processing' || order.fulfillmentStatus === 'roasting') {
    return { dotColor: '#D97706', label: paid ? 'Roasting & packaging' : 'Processing' };
  }
  if (isReported) {
    return { dotColor: '#D97706', label: 'Payment verifying' };
  }
  if (order.paymentStatus === 'partially_paid') {
    return { dotColor: '#D97706', label: 'Partially paid' };
  }
  if (!paid && order.paymentMethod === 'paybill') {
    return { dotColor: '#D97706', label: 'Awaiting M-Pesa payment' };
  }
  if (order.paymentMethod === 'cod') {
    return { dotColor: '#2563EB', label: paid ? 'COD Settled' : 'Cash on delivery' };
  }
  return { dotColor: '#16A34A', label: paid ? 'Order confirmed' : 'Order received' };
};

const OverviewTab = ({ user, orders = [], onNavigate }) => {
  const navigate = useNavigate();
  const { token, showNotification } = useContext(AppContext);
  const [confirmingDelivery, setConfirmingDelivery] = useState(false);

  const activeToken = token || (JSON.parse(localStorage.getItem('auth') || '{}').token);

  const handleConfirmDelivery = async (order) => {
    if (!window.confirm(`Confirm receipt of Order #${order.orderNumber}?`)) return;
    setConfirmingDelivery(true);
    try {
      const res = await fetch(`/api/orders/${order._id}/confirm-delivery`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${activeToken}`,
          'Content-Type': 'application/json'
        }
      });
      const data = await res.json();
      if (data.success) {
        showNotification?.('Package arrival confirmed! Thank you.', 'success');
        order.fulfillmentStatus = 'delivered';
        order.customerDeliveredConfirmed = true;
      } else {
        showNotification?.(data.message || 'Confirmation failed', 'error');
      }
    } catch {
      showNotification?.('Network error during confirmation', 'error');
    } finally {
      setConfirmingDelivery(false);
    }
  };

  // Group active vs delivered
  const { activeOrders, deliveredOrders, latestOrder } = useMemo(() => {
    const active = orders.filter(o => {
      const isCancelled = o.status === 'cancelled' || o.orderStatus === 'cancelled';
      const isDelivered = o.fulfillmentStatus === 'delivered';
      return !isCancelled && !isDelivered;
    });

    const delivered = orders.filter(o => {
      const isCancelled = o.status === 'cancelled' || o.orderStatus === 'cancelled';
      return o.fulfillmentStatus === 'delivered' && !isCancelled;
    });

    const latest = orders.length > 0 ? orders[0] : null;
    return { activeOrders: active, deliveredOrders: delivered, latestOrder: latest };
  }, [orders]);

  const fullName = user?.firstName
    ? `${user.firstName} ${user.lastName || ''}`.trim()
    : (user?.name || user?.email?.split('@')[0] || 'Member');

  const formatOrderDate = (dateStr) => {
    if (!dateStr) return 'Recent';
    try {
      return new Date(dateStr).toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'short',
        year: 'numeric'
      });
    } catch {
      return 'Recent';
    }
  };

  return (
    <div className="cd-canvas">
      {/* ══ Welcome Header ══ */}
      <header className="cd-header">
        <span className="cd-eyebrow">— YOUR ACCOUNT</span>
        <h2 className="cd-title">
          Welcome back, {fullName}
        </h2>
        <p className="cd-subtitle">
          Direct dispatch from our highland estate in Bomet to your doorstep.
        </p>
      </header>

      {/* ══ 2FA Security Notice (if not enabled) ══ */}
      {!user?.twoFactorEnabled && (
        <aside className="cd-support-banner" style={{ borderLeft: '3px solid var(--cd-accent)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.85rem' }}>
            <FaShieldAlt style={{ color: 'var(--cd-accent)', fontSize: '1.2rem', flexShrink: 0 }} />
            <div>
              <h4 className="cd-support-title">Protect your account with 2FA</h4>
              <p className="cd-support-desc">
                Enable two-factor authentication for extra protection whenever you sign in.
              </p>
            </div>
          </div>

          <button
            type="button"
            className="cd-btn cd-btn-outline"
            onClick={() => onNavigate('security')}
          >
            Enable 2FA ↗
          </button>
        </aside>
      )}

      {/* ══ 3 Clean Stat Tiles (No Neon Boxes) ══ */}
      <div className="cd-overview-metrics-grid">
        {/* TOTAL ORDERS */}
        <div
          className="cd-metric-card"
          onClick={() => onNavigate('orders')}
          role="button"
          tabIndex={0}
        >
          <div className="cd-metric-header">
            <span className="cd-metric-label">TOTAL ORDERS</span>
            <FaShoppingBag className="cd-metric-icon" />
          </div>
          <div className="cd-metric-value">{orders.length}</div>
          <div className="cd-metric-footer">
            <span>{orders.length === 1 ? '1 order placed' : `${orders.length} orders placed`}</span>
            <span className="cd-metric-arrow">View all →</span>
          </div>
        </div>

        {/* IN PROGRESS */}
        <div
          className="cd-metric-card"
          onClick={() => onNavigate('orders')}
          role="button"
          tabIndex={0}
        >
          <div className="cd-metric-header">
            <span className="cd-metric-label">IN PROGRESS</span>
            <FaClock className="cd-metric-icon" />
          </div>
          <div className="cd-metric-value">{activeOrders.length}</div>
          <div className="cd-metric-footer">
            <span>{activeOrders.length === 0 ? 'No active roasts' : `${activeOrders.length} active`}</span>
            <span className="cd-metric-arrow">Track →</span>
          </div>
        </div>

        {/* DELIVERED */}
        <div
          className="cd-metric-card"
          onClick={() => onNavigate('orders')}
          role="button"
          tabIndex={0}
        >
          <div className="cd-metric-header">
            <span className="cd-metric-label">DELIVERED</span>
            <FaTruck className="cd-metric-icon" />
          </div>
          <div className="cd-metric-value">{deliveredOrders.length}</div>
          <div className="cd-metric-footer">
            <span>{deliveredOrders.length === 1 ? '1 order delivered' : `${deliveredOrders.length} delivered`}</span>
            <span className="cd-metric-arrow">History →</span>
          </div>
        </div>
      </div>

      {/* ══ Recent Activity / Latest Order ══ */}
      <div className="cd-card-panel">
        <div className="cd-panel-header">
          <div className="cd-panel-title-wrap">
            <h3 className="cd-panel-title">Latest Order</h3>
          </div>
          <button
            type="button"
            className="cd-btn-text cd-btn-support"
            onClick={() => onNavigate('orders')}
          >
            All Orders →
          </button>
        </div>

        {orders && orders.length > 0 ? (
          <div className="cd-orders-list">
            {orders.slice(0, 2).map(orderItem => {
              const isItemCancelled = orderItem.status === 'cancelled' || orderItem.orderStatus === 'cancelled';
              const isShipped = orderItem.fulfillmentStatus === 'shipped';
              const paid = isOrderPaid(orderItem);
              const statusMeta = getOrderStatusMeta(orderItem);
              const trackingCode = orderItem.trackingNumber || orderItem.orderNumber;
              const receiptUrl = `/api/orders/${orderItem._id || orderItem.orderNumber}/receipt${activeToken ? `?token=${encodeURIComponent(activeToken)}` : ''}`;

              return (
                <article key={orderItem._id} className="cd-order-card">
                  {/* Top Meta Strip */}
                  <div className="cd-order-top">
                    <div className="cd-order-meta-group">
                      <span className="cd-order-number">
                        Order #{orderItem.orderNumber}
                      </span>
                      <span className="cd-order-dot-sep" />
                      <span className="cd-order-date">
                        {formatOrderDate(orderItem.createdAt)}
                      </span>
                      {orderItem.trackingNumber && (
                        <>
                          <span className="cd-order-dot-sep" />
                          <span className="cd-order-tracking-code">
                            Tracking Code: <strong>{orderItem.trackingNumber}</strong>
                          </span>
                        </>
                      )}
                    </div>

                    {/* Quiet Status Indicator */}
                    <div className="cd-status-indicator">
                      <span
                        className="cd-status-dot"
                        style={{ backgroundColor: statusMeta.dotColor }}
                        aria-hidden="true"
                      />
                      <span className="cd-status-label">{statusMeta.label}</span>
                    </div>
                  </div>

                  <div className="cd-divider" />

                  {/* Summary Row */}
                  <div className="cd-order-bottom">
                    <div className="cd-total-block">
                      <span className="cd-total-label">Total</span>
                      <span className="cd-total-amount">
                        KES {Number(orderItem.total || orderItem.totalAmount || 0).toLocaleString()}
                      </span>
                    </div>

                    <div className="cd-actions-block">
                      {paid && !isItemCancelled && (
                        <a
                          href={receiptUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="cd-btn cd-btn-outline"
                          title="Download Official Receipt"
                        >
                          <FaReceipt style={{ fontSize: '0.8rem' }} />
                          <span>Receipt</span>
                        </a>
                      )}

                      {!isItemCancelled && isShipped && !orderItem.customerDeliveredConfirmed && (
                        <button
                          type="button"
                          className="cd-btn cd-btn-confirm"
                          onClick={() => handleConfirmDelivery(orderItem)}
                          disabled={confirmingDelivery}
                        >
                          <FaCheck style={{ fontSize: '0.75rem' }} />
                          <span>{confirmingDelivery ? 'Confirming…' : 'Confirm Arrival'}</span>
                        </button>
                      )}

                      {!isItemCancelled ? (
                        <button
                          type="button"
                          className="cd-btn cd-btn-primary"
                          onClick={() => navigate(`/track-order/${trackingCode}`)}
                        >
                          <span>Track Live</span>
                          <FaArrowRight style={{ fontSize: '0.7rem' }} />
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="cd-btn cd-btn-outline"
                          onClick={() => onNavigate('orders')}
                        >
                          View Details
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <div className="cd-empty-state">
            <div className="cd-empty-icon" aria-hidden="true">
              <FaShoppingBag />
            </div>
            <h4 className="cd-empty-title">No orders yet</h4>
            <p className="cd-empty-text">
              Your first harvest dispatch will appear here, from Highland roasting through doorstep handover.
            </p>
            <button
              type="button"
              className="cd-btn cd-btn-primary"
              onClick={() => navigate('/#coffee-shop')}
            >
              Shop Fresh Roasts →
            </button>
          </div>
        )}
      </div>

      {/* ══ Account In Good Standing Banner ══ */}
      <aside className="cd-support-banner">
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.85rem' }}>
          <div
            style={{
              width: '32px',
              height: '32px',
              borderRadius: '50%',
              background: 'rgba(22, 163, 74, 0.1)',
              color: '#16A34A',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: '0.85rem',
              flexShrink: 0
            }}
          >
            <FaCheck />
          </div>
          <div>
            <h4 className="cd-support-title">Account is in good standing</h4>
            <p className="cd-support-desc">
              {user?.twoFactorEnabled
                ? 'Two-step verification is active on your customer account.'
                : 'Protected with zero-trust token authentication.'}
            </p>
          </div>
        </div>
      </aside>
    </div>
  );
};

export default OverviewTab;
