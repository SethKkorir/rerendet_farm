// client/src/components/Account/CustomerOrdersTab.jsx — Minimalist Editorial Customer Orders
import React, { useState, useContext, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  FaSearch, FaReceipt, FaArrowRight, FaTruck, FaRedo, FaExternalLinkAlt, FaCheck
} from 'react-icons/fa';
import { AppContext } from '../../context/AppContext';
import './OrdersTab.css';

/* ── Safe Product Image Resolver ── */
const getItemImage = (item) => {
  if (item?.product?.images && item.product.images.length > 0) {
    const img = item.product.images[0];
    return typeof img === 'string' ? img : img?.url || '/hero-product.png';
  }
  if (item?.product?.image) return item.product.image;
  if (item?.image) return item.image;
  return '/hero-product.png';
};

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
    return {
      dotColor: '#9CA3AF',
      label: 'Cancelled',
      description: 'Order was cancelled'
    };
  }
  if (isDelivered) {
    return {
      dotColor: '#16A34A',
      label: 'Delivered',
      description: 'Handed over to customer'
    };
  }
  if (isShipped) {
    return {
      dotColor: '#D97706',
      label: 'Out for delivery',
      description: 'Dispatched from Bomet roastery'
    };
  }
  if (order.fulfillmentStatus === 'processing' || order.fulfillmentStatus === 'roasting') {
    return {
      dotColor: '#D97706',
      label: paid ? 'Roasting & packaging' : 'Processing',
      description: 'Batch being prepared'
    };
  }
  if (isReported) {
    return {
      dotColor: '#D97706',
      label: 'Payment verifying',
      description: 'M-Pesa code submitted'
    };
  }
  if (order.paymentStatus === 'partially_paid') {
    return {
      dotColor: '#D97706',
      label: 'Partially paid',
      description: 'Awaiting remaining balance'
    };
  }
  if (!paid && order.paymentMethod === 'paybill') {
    return {
      dotColor: '#D97706',
      label: 'Awaiting M-Pesa payment',
      description: 'Prompt sent or awaiting code'
    };
  }
  if (order.paymentMethod === 'cod') {
    return {
      dotColor: '#2563EB',
      label: paid ? 'COD Settled' : 'Cash on delivery',
      description: 'Pay on parcel handover'
    };
  }
  return {
    dotColor: '#16A34A',
    label: paid ? 'Order confirmed' : 'Order received',
    description: 'Received at roastery'
  };
};

const CustomerOrdersTab = ({ orders = [], loading = false, onRefresh }) => {
  const navigate = useNavigate();
  const { token, showNotification, addToCart, setIsCartOpen } = useContext(AppContext);

  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [cancellingId, setCancellingId] = useState(null);
  const [confirmingDeliveryId, setConfirmingDeliveryId] = useState(null);

  // Active auth token
  const activeToken = token || (JSON.parse(localStorage.getItem('auth') || '{}').token);

  const handleConfirmDelivery = async (order) => {
    if (!window.confirm(`Confirm receipt of Order #${order.orderNumber}?`)) return;
    setConfirmingDeliveryId(order._id);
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
        onRefresh?.();
      } else {
        showNotification?.(data.message || 'Confirmation failed', 'error');
      }
    } catch {
      showNotification?.('Network error during confirmation', 'error');
    } finally {
      setConfirmingDeliveryId(null);
    }
  };

  const handleReorder = (order) => {
    if (!order.items || order.items.length === 0) {
      navigate('/#coffee-shop');
      return;
    }
    order.items.forEach(item => {
      addToCart?.(
        item.product || { _id: item.productId, name: item.name, price: item.price, images: item.image ? [item.image] : [] },
        item.quantity || 1,
        item.size || '250g',
        item.grind || 'Whole Bean'
      );
    });
    setIsCartOpen?.(true);
    showNotification?.('Items added to your bag!', 'success');
  };

  const handleCancelOrder = async (order) => {
    if (!window.confirm(`Are you sure you want to cancel order #${order.orderNumber}?`)) return;
    setCancellingId(order._id);
    try {
      const res = await fetch(`/api/orders/${order._id}/cancel`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${activeToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          cancellationReason: 'changed_mind',
          cancellationNote: 'Cancelled via customer portal'
        })
      });
      const data = await res.json();
      if (data.success) {
        showNotification?.('Order cancelled successfully', 'success');
        onRefresh?.();
      } else {
        showNotification?.(data.message || 'Cancellation failed', 'error');
      }
    } catch {
      showNotification?.('Network error during cancellation', 'error');
    } finally {
      setCancellingId(null);
    }
  };

  // Filter Orders
  const filteredOrders = useMemo(() => {
    return orders.filter(order => {
      const isCancelled = order.status === 'cancelled' || order.orderStatus === 'cancelled';
      const isDelivered = order.fulfillmentStatus === 'delivered';
      const isActive = !isCancelled && !isDelivered;

      if (statusFilter === 'active' && !isActive) return false;
      if (statusFilter === 'delivered' && (!isDelivered || isCancelled)) return false;
      if (statusFilter === 'cancelled' && !isCancelled) return false;

      if (!searchTerm.trim()) return true;

      const term = searchTerm.toLowerCase();
      const numMatch = order.orderNumber?.toLowerCase().includes(term);
      const trackingMatch = String(order.trackingNumber || '').toLowerCase().includes(term);
      const itemMatch = order.items?.some(it =>
        (it.product?.name || it.name)?.toLowerCase().includes(term)
      );

      return numMatch || trackingMatch || itemMatch;
    });
  }, [orders, statusFilter, searchTerm]);

  return (
    <div className="cd-canvas">
      {/* ══ Header ══ */}
      <header className="cd-header">
        <span className="cd-eyebrow">— YOUR ACCOUNT</span>
        <h2 className="cd-title">My Orders</h2>
        <p className="cd-subtitle">
          Direct dispatch from our highland estate in Bomet to your doorstep.
        </p>
      </header>

      {/* ══ Search & Filter Toolbar ══ */}
      <div className="cd-controls-bar">
        <div className="cd-filter-group">
          <button
            type="button"
            className={`cd-filter-pill ${statusFilter === 'all' ? 'active' : ''}`}
            onClick={() => setStatusFilter('all')}
          >
            All Orders
          </button>
          <button
            type="button"
            className={`cd-filter-pill ${statusFilter === 'active' ? 'active' : ''}`}
            onClick={() => setStatusFilter('active')}
          >
            In Progress
          </button>
          <button
            type="button"
            className={`cd-filter-pill ${statusFilter === 'delivered' ? 'active' : ''}`}
            onClick={() => setStatusFilter('delivered')}
          >
            Delivered
          </button>
          <button
            type="button"
            className={`cd-filter-pill ${statusFilter === 'cancelled' ? 'active' : ''}`}
            onClick={() => setStatusFilter('cancelled')}
          >
            Cancelled
          </button>
        </div>

        <div className="cd-search-wrap">
          <FaSearch className="cd-search-icon" />
          <input
            type="text"
            placeholder="Search by order #, tracking code, or item…"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="cd-search-input"
          />
        </div>
      </div>

      {/* ══ Orders Container ══ */}
      <div className="cd-card-panel">
        <div className="cd-panel-header">
          <div className="cd-panel-title-wrap">
            <h3 className="cd-panel-title">Order History</h3>
            <span className="cd-panel-count">
              {filteredOrders.length === 1 ? '1 order placed' : `${filteredOrders.length} orders placed`}
            </span>
          </div>
        </div>

        {/* ══ Orders List ══ */}
        {loading ? (
          <div className="cd-state-loading">
            <p>Loading your orders…</p>
          </div>
        ) : filteredOrders.length > 0 ? (
          <div className="cd-orders-list">
            {filteredOrders.map(order => {
              const isCancelled = order.status === 'cancelled' || order.orderStatus === 'cancelled';
              const isCancelable = !isCancelled && (order.fulfillmentStatus === 'unfulfilled' || !order.fulfillmentStatus);
              const isShipped = order.fulfillmentStatus === 'shipped';
              const isDelivered = order.fulfillmentStatus === 'delivered';
              const paid = isOrderPaid(order);
              const statusMeta = getOrderStatusMeta(order);
              const items = order.items || [];
              const trackingCode = order.trackingNumber || order.orderNumber;

              const formattedDate = order.createdAt
                ? new Date(order.createdAt).toLocaleDateString('en-GB', {
                    day: 'numeric',
                    month: 'short',
                    year: 'numeric'
                  })
                : 'Recent';

              const receiptUrl = `/api/orders/${order._id || order.orderNumber}/receipt${activeToken ? `?token=${encodeURIComponent(activeToken)}` : ''}`;

              return (
                <article key={order._id} className="cd-order-card">
                  {/* Top Meta Strip */}
                  <div className="cd-order-top">
                    <div className="cd-order-meta-group">
                      <span className="cd-order-number">Order #{order.orderNumber}</span>
                      <span className="cd-order-dot-sep" />
                      <span className="cd-order-date">{formattedDate}</span>
                      {order.trackingNumber && (
                        <>
                          <span className="cd-order-dot-sep" />
                          <span className="cd-order-tracking-code">
                            Tracking Code: <strong>{order.trackingNumber}</strong>
                          </span>
                        </>
                      )}
                    </div>

                    {/* Quiet Status Indicator: Dot + Clean Text (No Loud Badges) */}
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

                  {/* Items List */}
                  <div className="cd-items-list">
                    {items.map((item, idx) => (
                      <div key={idx} className="cd-item-row">
                        <div className="cd-item-left">
                          <img
                            src={getItemImage(item)}
                            alt={item.name}
                            className="cd-item-thumb"
                            onError={(e) => { e.target.src = '/hero-product.png'; }}
                          />
                          <div className="cd-item-details">
                            <span className="cd-item-name">{item.product?.name || item.name}</span>
                            <span className="cd-item-meta">
                              {item.size || '250g'} · {item.grind || 'Whole Bean'} · Qty: {item.quantity}
                            </span>
                          </div>
                        </div>

                        <span className="cd-item-price">
                          KES {(item.price * item.quantity).toLocaleString()}
                        </span>
                      </div>
                    ))}
                  </div>

                  <div className="cd-divider" />

                  {/* Bottom Strip: Total & Quiet Action Buttons */}
                  <div className="cd-order-bottom">
                    <div className="cd-total-block">
                      <span className="cd-total-label">Total</span>
                      <span className="cd-total-amount">
                        KES {order.total?.toLocaleString()}
                      </span>
                    </div>

                    <div className="cd-actions-block">
                      {/* Cancel Order Link if eligible */}
                      {isCancelable && (
                        <button
                          type="button"
                          className="cd-btn-text cd-btn-cancel"
                          disabled={cancellingId === order._id}
                          onClick={() => handleCancelOrder(order)}
                        >
                          {cancellingId === order._id ? 'Cancelling…' : 'Cancel order'}
                        </button>
                      )}

                      {/* Download Receipt for Paid Orders */}
                      {paid && !isCancelled && (
                        <a
                          href={receiptUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="cd-btn cd-btn-outline"
                          title="Download Official PDF Receipt"
                        >
                          <FaReceipt style={{ fontSize: '0.8rem' }} />
                          <span>Receipt</span>
                        </a>
                      )}

                      {/* Complete / Report Payment if pending Paybill */}
                      {!isCancelled && !paid && order.paymentMethod === 'paybill' && (
                        <button
                          type="button"
                          className="cd-btn cd-btn-outline"
                          onClick={() => navigate(`/track-order/${trackingCode}`)}
                        >
                          {order.paymentStatus === 'payment_reported' || order.paymentReporting?.reported
                            ? 'Payment Reported'
                            : 'Complete Payment'}
                        </button>
                      )}

                      {/* Confirm Delivery if Shipped & Unconfirmed */}
                      {!isCancelled && isShipped && !order.customerDeliveredConfirmed && (
                        <button
                          type="button"
                          className="cd-btn cd-btn-confirm"
                          onClick={() => handleConfirmDelivery(order)}
                          disabled={confirmingDeliveryId === order._id}
                        >
                          <FaCheck style={{ fontSize: '0.75rem' }} />
                          <span>{confirmingDeliveryId === order._id ? 'Confirming…' : 'Confirm Arrival'}</span>
                        </button>
                      )}

                      {/* Buy Again Button */}
                      <button
                        type="button"
                        className="cd-btn cd-btn-outline"
                        onClick={() => handleReorder(order)}
                      >
                        <FaRedo style={{ fontSize: '0.7rem' }} />
                        <span>Order Again</span>
                      </button>

                      {/* Primary Track Order Action */}
                      <button
                        type="button"
                        className="cd-btn cd-btn-primary"
                        onClick={() => navigate(`/track-order/${trackingCode}`)}
                      >
                        <span>Track Live</span>
                        <FaArrowRight style={{ fontSize: '0.7rem' }} />
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          /* Empty State */
          <div className="cd-empty-state">
            <div className="cd-empty-icon" aria-hidden="true">
              <FaTruck />
            </div>
            <h4 className="cd-empty-title">Your order history starts here</h4>
            <p className="cd-empty-text">
              When you order our single-origin highland roast, your order status, tracking code, and official receipt will appear here.
            </p>
            <button
              type="button"
              className="cd-btn cd-btn-primary"
              onClick={() => navigate('/#coffee-shop')}
            >
              Explore Coffee Selection →
            </button>
          </div>
        )}
      </div>

      {/* ══ Help / Support Footer Banner ══ */}
      <aside className="cd-support-banner">
        <div>
          <h4 className="cd-support-title">Need a hand with an order?</h4>
          <p className="cd-support-desc">
            Our Bomet roastery team can assist with delivery inquiries and order updates.
          </p>
        </div>

        <button
          type="button"
          className="cd-btn-text cd-btn-support"
          onClick={() => navigate('/account?tab=tickets')}
        >
          Visit Help & Support ↗
        </button>
      </aside>
    </div>
  );
};

export default CustomerOrdersTab;
