// src/components/Admin/OrdersManagement.jsx
import React, { useState, useEffect, useContext, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { AppContext } from '../../context/AppContext';
import { motion, AnimatePresence } from 'framer-motion';
import {
  FaSearch, FaSync, FaBoxOpen, FaTimes, FaChevronLeft, FaChevronRight,
  FaCheck, FaCopy, FaArrowRight, FaWhatsapp, FaFileAlt, FaSms,
  FaExternalLinkAlt, FaLock, FaClipboardList, FaBell, FaFire, FaTruck
} from 'react-icons/fa';
import { formatOfficialReceiptNo } from '../../utils/receiptHelper';
import './OrdersManagement.css';

// ─── Config ─────────────────────────────────────────────────────
const PAYMENT_STATUS = {
  paid: { label: 'Paid', tone: 'green' },
  pending: { label: 'Awaiting payment', tone: 'amber' },
  payment_reported: { label: 'Payment reported', tone: 'amber' },
  partially_paid: { label: 'Partially paid', tone: 'orange' },
  expired: { label: 'Expired', tone: 'gray' },
  failed: { label: 'Failed', tone: 'red' },
  refunded: { label: 'Refunded', tone: 'gray' },
};

const FULFILLMENT_CONFIG = {
  unfulfilled: { label: 'Received', step: 0, tone: 'gray' },
  received: { label: 'Received', step: 0, tone: 'gray' },
  roasting: { label: 'Roasting', step: 1, tone: 'gold' },
  packed: { label: 'Packed', step: 2, tone: 'blue' },
  shipped: { label: 'Out for delivery', step: 3, tone: 'purple' },
  out_for_delivery: { label: 'Out for delivery', step: 3, tone: 'purple' },
  delivered: { label: 'Delivered', step: 4, tone: 'green' },
  returned: { label: 'Returned', step: -1, tone: 'red' },
};

const PIPELINE_STEPS = ['unfulfilled', 'roasting', 'packed', 'shipped', 'delivered'];

const NEXT_FULFILLMENT_STAGE = {
  unfulfilled: { status: 'roasting', label: 'Roasting', buttonLabel: 'Start roasting' },
  received: { status: 'roasting', label: 'Roasting', buttonLabel: 'Start roasting' },
  roasting: { status: 'packed', label: 'Packing & quality check', buttonLabel: 'Mark packed' },
  packed: { status: 'shipped', label: 'Courier handover', buttonLabel: 'Out for delivery' },
  shipped: { status: 'delivered', label: 'Delivery', buttonLabel: 'Mark delivered' },
  out_for_delivery: { status: 'delivered', label: 'Delivery', buttonLabel: 'Mark delivered' },
};

const STATUS_TABS = [
  { id: 'all', label: 'All' },
  { id: 'payment_queue', label: 'To Verify' },
  { id: 'unfulfilled', label: 'Received' },
  { id: 'roasting', label: 'Roasting' },
  { id: 'packed', label: 'Packed' },
  { id: 'shipped', label: 'Out for Delivery' },
  { id: 'delivered', label: 'Delivered' },
  { id: 'returned', label: 'Returned' },
];

const DATE_PRESETS = [
  { id: 'all', label: 'All time' },
  { id: 'today', label: 'Today' },
  { id: '7days', label: 'Last 7 days' },
  { id: '30days', label: 'Last 30 days' },
  { id: 'thisMonth', label: 'This month' },
  { id: 'lastMonth', label: 'Last month' },
  { id: 'custom', label: 'Custom range' },
];

const formatDate = (d) => !d ? '—' : new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const formatTime = (d) => !d ? '' : new Date(d).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
const formatDateTime = (d) => !d ? '—' : new Date(d).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const kes = (n) => `KES ${Number(n || 0).toLocaleString()}`;

const getCustomerName = (order, fallback = 'Customer') =>
  order.contact?.name ||
  (order.user ? `${order.user.firstName || ''} ${order.user.lastName || ''}`.trim() : '') ||
  order.shippingAddress?.name ||
  `${order.shippingAddress?.firstName || ''} ${order.shippingAddress?.lastName || ''}`.trim() ||
  fallback;

const getCustomerPhone = (order) => order.contact?.phone || order.shippingAddress?.phone || order.user?.phone || '';
const getCustomerEmail = (order) => order.user?.email || order.contact?.email || order.shippingAddress?.email || '';
const getTown = (order) => order.shipping?.town || order.shippingAddress?.town || order.shippingAddress?.city || '';
const getSubCounty = (order) => order.shipping?.subCounty || order.shippingAddress?.subCounty || '';
const getCounty = (order) => order.shipping?.county || order.shippingAddress?.county || '';
const getAddress = (order) => order.shipping?.address || order.shippingAddress?.address || order.shippingAddress?.landmark || '';

const paymentMethodLabel = (order) => {
  if (order.paymentMethod === 'paybill' || order.paymentReporting?.reported) return 'DTB M-Pesa Paybill';
  if (order.paymentMethod === 'cod') return 'Cash on delivery';
  if (order.paymentMethod === 'mpesa') return 'M-Pesa STK';
  return order.paymentMethod || '—';
};

// ─── Plain Status Text (dot + label, no badges) ─────────────────
const StatusText = ({ tone = 'gray', label }) => (
  <span className={`om-status om-tone-${tone}`}>
    <span className="om-status-dot" />
    {label}
  </span>
);

const PaymentStatus = ({ status }) => {
  const cfg = PAYMENT_STATUS[status] || { label: status || 'Unknown', tone: 'amber' };
  return <StatusText tone={cfg.tone} label={cfg.label} />;
};

const FulfillmentStatus = ({ status }) => {
  const cfg = FULFILLMENT_CONFIG[status] || FULFILLMENT_CONFIG.unfulfilled;
  return <StatusText tone={cfg.tone} label={cfg.label} />;
};

// ─── Progress Stepper ───────────────────────────────────────────
const FulfillPipeline = ({ status }) => {
  if (status === 'returned') {
    return <div className="om-stepper-returned">This order was marked as returned.</div>;
  }
  const current = FULFILLMENT_CONFIG[status]?.step ?? 0;
  return (
    <ol className="om-stepper">
      {PIPELINE_STEPS.map((step) => {
        const cfg = FULFILLMENT_CONFIG[step];
        const done = current > cfg.step;
        const active = current === cfg.step;
        return (
          <li key={step} className={`om-step ${done ? 'done' : ''} ${active ? 'active' : ''}`}>
            <span className="om-step-marker">{done ? <FaCheck /> : cfg.step + 1}</span>
            <span className="om-step-label">{cfg.label}</span>
          </li>
        );
      })}
    </ol>
  );
};

// ═══════════════════════════════════════════════════════════════
//  MAIN COMPONENT
// ═══════════════════════════════════════════════════════════════
const OrdersManagement = () => {
  const { showNotification, token } = useContext(AppContext);
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);
  const [stats, setStats] = useState({ total: 0, awaitingPayment: 0, paymentReported: 0, pending: 0, shipped: 0 });
  const [searchTerm, setSearchTerm] = useState('');
  const [datePreset, setDatePreset] = useState('all');
  const [filters, setFilters] = useState({
    paymentStatus: 'all',
    fulfillmentStatus: 'all',
    search: '',
    startDate: '',
    endDate: '',
    page: 1,
    limit: 25
  });
  const [pagination, setPagination] = useState({});
  const [selectedOrder, setSelectedOrder] = useState(null);

  useEffect(() => {
    const t = setTimeout(() => setFilters(p => ({ ...p, search: searchTerm, page: 1 })), 400);
    return () => clearTimeout(t);
  }, [searchTerm]);

  useEffect(() => { fetchOrders(); }, [filters]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const pollInterval = setInterval(() => {
      fetchOrders(true);
    }, 6000);
    return () => clearInterval(pollInterval);
  }, [filters, selectedOrder?._id]); // eslint-disable-line react-hooks/exhaustive-deps

  const fetchOrders = async (silent = false) => {
    try {
      if (!silent) setLoading(true);
      const params = new URLSearchParams();
      Object.keys(filters).forEach(k => {
        if (filters[k] && filters[k] !== 'all') params.append(k, filters[k]);
      });

      const res = await fetch(`/api/admin/orders?${params}`, {
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' }
      });
      if (!res.ok) throw new Error('Failed to fetch orders');
      const data = await res.json();

      if (data.success) {
        const orderList = data.data.orders || [];
        setOrders(orderList);
        setPagination(data.data.pagination || {});

        if (selectedOrder) {
          const updatedSelected = orderList.find(o => o._id === selectedOrder._id);
          if (updatedSelected) setSelectedOrder(updatedSelected);
        }

        const counts = data.data.counts || {};
        setStats({
          total: data.data.pagination?.total || orderList.length,
          awaitingPayment: counts.awaitingPayment ?? orderList.filter(o => o.paymentMethod === 'paybill' && o.paymentStatus === 'pending' && !o.paymentReporting?.reported && o.orderStatus !== 'cancelled').length,
          paymentReported: counts.paymentReported ?? orderList.filter(o => o.paymentMethod === 'paybill' && (o.paymentStatus === 'payment_reported' || o.paymentReporting?.reported) && o.paymentStatus !== 'paid' && o.orderStatus !== 'cancelled').length,
          pending: counts.awaitingPrep ?? orderList.filter(o => (o.paymentStatus === 'paid' || o.paymentMethod === 'cod') && o.fulfillmentStatus === 'unfulfilled' && o.orderStatus !== 'cancelled').length,
          shipped: orderList.filter(o => o.fulfillmentStatus === 'shipped' || o.fulfillmentStatus === 'out_for_delivery').length,
        });
      }
    } catch (err) {
      showNotification(err.message || 'Failed to load orders', 'error');
      setOrders([]);
    } finally {
      setLoading(false);
    }
  };

  const postAction = async (url, payload, { method = 'POST', successMsg, errorMsg }) => {
    const res = await fetch(url, {
      method,
      headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success) throw new Error(data.message || errorMsg);
    if (successMsg !== null) showNotification(data.message || successMsg, 'success');
    return data;
  };

  const handleConfirmPayment = async (orderId, payload) => {
    try {
      const data = await postAction(`/api/admin/orders/${orderId}/confirm-payment`, payload, {
        successMsg: 'Payment confirmed', errorMsg: 'Payment confirmation failed'
      });
      fetchOrders();
      if (selectedOrder?._id === orderId && data.data) setSelectedOrder(data.data);
      return true;
    } catch (err) {
      showNotification(err.message || 'Confirmation failed', 'error');
      return false;
    }
  };

  const handleRejectPayment = async (orderId, payload) => {
    try {
      const res = await fetch(`/api/admin/orders/${orderId}/reject-payment`, {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const data = await res.json();
      if (!res.ok || !data.success) throw new Error(data.message || 'Failed to reject payment code');
      showNotification(data.message || 'Payment code rejected and customer emailed', data.cancelled ? 'warning' : 'info');
      fetchOrders();
      if (selectedOrder?._id === orderId && data.data) setSelectedOrder(data.data);
      return true;
    } catch (err) {
      showNotification(err.message || 'Failed to reject payment code', 'error');
      return false;
    }
  };

  const updateOrderStatus = async (orderId, updates) => {
    try {
      await postAction(`/api/admin/orders/${orderId}/status`, { ...updates, notifyCustomer: true }, {
        method: 'PUT', successMsg: null, errorMsg: 'Failed to update'
      });
      showNotification('Order updated', 'success');
      fetchOrders();
      if (selectedOrder?._id === orderId) setSelectedOrder(prev => ({ ...prev, ...updates }));
      return true;
    } catch (err) {
      showNotification(err.message || 'Update failed', 'error');
      return false;
    }
  };

  const handleManualOverride = async (orderId, payload) => {
    try {
      const data = await postAction(`/api/admin/orders/${orderId}/manual-override`, payload, {
        successMsg: null, errorMsg: 'Failed to override payment'
      });
      showNotification('Order marked as paid', 'success');
      fetchOrders();
      if (selectedOrder?._id === orderId && data.data) setSelectedOrder(data.data);
      return true;
    } catch (err) {
      showNotification(err.message || 'Manual override failed', 'error');
      return false;
    }
  };

  const handleRefund = async (orderId, payload) => {
    try {
      const data = await postAction(`/api/admin/orders/${orderId}/refund`, payload, {
        successMsg: 'Refund processed', errorMsg: 'Failed to initiate refund'
      });
      fetchOrders();
      if (selectedOrder?._id === orderId && data.data) setSelectedOrder(data.data);
      return true;
    } catch (err) {
      showNotification(err.message || 'Refund processing failed', 'error');
      return false;
    }
  };

  const handleDatePreset = (preset) => {
    setDatePreset(preset);
    if (preset === 'custom') return;

    const now = new Date();
    const iso = (d) => d.toISOString().slice(0, 10);
    let start = '';
    let end = '';

    if (preset === 'today') {
      start = iso(now); end = iso(now);
    } else if (preset === '7days') {
      start = iso(new Date(now.getTime() - 7 * 864e5)); end = iso(now);
    } else if (preset === '30days') {
      start = iso(new Date(now.getTime() - 30 * 864e5)); end = iso(now);
    } else if (preset === 'thisMonth') {
      start = iso(new Date(now.getFullYear(), now.getMonth(), 1)); end = iso(now);
    } else if (preset === 'lastMonth') {
      start = iso(new Date(now.getFullYear(), now.getMonth() - 1, 1));
      end = iso(new Date(now.getFullYear(), now.getMonth(), 0));
    }

    setFilters(p => ({ ...p, startDate: start, endDate: end, page: 1 }));
  };

  const setStatusTab = (id) => setFilters(p => ({ ...p, fulfillmentStatus: id, page: 1 }));

  const tabCounts = useMemo(() => ({
    all: pagination.total || orders.length,
    payment_queue: stats.paymentReported || 0,
  }), [orders.length, pagination.total, stats.paymentReported]);

  const kpis = [
    { label: 'Total Orders', value: pagination.total || stats.total || 0, sub: 'All-time volume', tab: 'all', icon: <FaClipboardList />, accent: 'gold' },
    { label: 'Needs Verification', value: stats.paymentReported || 0, sub: 'Reported Paybill codes', tab: 'payment_queue', icon: <FaBell />, accent: 'amber' },
    { label: 'Ready to Roast', value: stats.pending || 0, sub: 'Paid & waiting prep', tab: 'unfulfilled', icon: <FaFire />, accent: 'green' },
    { label: 'Out for Delivery', value: stats.shipped || 0, sub: 'Dispatched with courier', tab: 'shipped', icon: <FaTruck />, accent: 'purple' },
  ];

  const hasActiveFilters = Boolean(
    searchTerm || filters.paymentStatus !== 'all' || filters.startDate || filters.endDate || filters.fulfillmentStatus !== 'all'
  );

  const clearFilters = () => {
    setSearchTerm('');
    setDatePreset('all');
    setFilters(p => ({ ...p, paymentStatus: 'all', fulfillmentStatus: 'all', search: '', startDate: '', endDate: '', page: 1 }));
  };

  return (
    <div className="orders-management">
      {/* Header */}
      <header className="om-header">
        <div>
          <div className="om-title-row">
            <h2 className="om-title">Orders</h2>
            <span className="om-title-count">{(pagination.total || stats.total || 0).toLocaleString()}</span>
          </div>
          <p className="om-subtitle">Verify payments, move paid orders into roasting, and track deliveries.</p>
        </div>
        <button className="om-btn om-btn-ghost" onClick={() => fetchOrders()} disabled={loading}>
          <FaSync className={loading ? 'om-spin' : ''} /> Refresh
        </button>
      </header>

      {/* 4-Card KPI Strip */}
      <div className="om-kpi-grid">
        {kpis.map(k => (
          <button
            key={k.label}
            type="button"
            className={`om-kpi-card om-accent-${k.accent} ${filters.fulfillmentStatus === k.tab ? 'active' : ''}`}
            onClick={() => setStatusTab(k.tab)}
          >
            <div className="om-kpi-top">
              <span className="om-kpi-label">{k.label}</span>
              <span className="om-kpi-icon">{k.icon}</span>
            </div>
            <span className="om-kpi-value">{Number(k.value).toLocaleString()}</span>
            <span className="om-kpi-sub">{k.sub}</span>
          </button>
        ))}
      </div>

      {/* Unified Orders Workspace Card */}
      <section className="om-table-card">
        <nav className="om-tabs" aria-label="Filter by order stage">
          {STATUS_TABS.map(tab => (
            <button
              key={tab.id}
              type="button"
              className={`om-tab ${filters.fulfillmentStatus === tab.id ? 'active' : ''}`}
              onClick={() => setStatusTab(tab.id)}
            >
              <span>{tab.label}</span>
              {tabCounts[tab.id] > 0 && <span className="om-tab-count am-num">{tabCounts[tab.id]}</span>}
            </button>
          ))}
        </nav>

        <div className="om-filters-row">
          <div className="om-search">
            <FaSearch className="om-search-icon" />
            <input
              type="text"
              placeholder="Search order #, customer, phone, or M-Pesa code…"
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
            />
            {searchTerm && (
              <button className="om-search-clear" onClick={() => setSearchTerm('')} aria-label="Clear search">
                <FaTimes />
              </button>
            )}
          </div>

          <div className="om-filter-selects">
            <select
              className="om-select"
              value={filters.paymentStatus}
              onChange={e => setFilters(p => ({ ...p, paymentStatus: e.target.value, page: 1 }))}
              aria-label="Payment status"
            >
              <option value="all">All payments</option>
              <option value="paid">Paid</option>
              <option value="pending">Pending</option>
              <option value="awaiting_payment">Awaiting payment</option>
              <option value="partially_paid">Partially paid</option>
              <option value="failed">Failed</option>
              <option value="expired">Expired</option>
              <option value="refunded">Refunded</option>
            </select>

            <select
              className="om-select"
              value={datePreset}
              onChange={e => handleDatePreset(e.target.value)}
              aria-label="Date range"
            >
              {DATE_PRESETS.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
          </div>

          {datePreset === 'custom' && (
            <div className="om-date-range">
              <input
                type="date"
                value={filters.startDate}
                onChange={e => setFilters(p => ({ ...p, startDate: e.target.value, page: 1 }))}
                aria-label="Start date"
              />
              <span>to</span>
              <input
                type="date"
                value={filters.endDate}
                onChange={e => setFilters(p => ({ ...p, endDate: e.target.value, page: 1 }))}
                aria-label="End date"
              />
            </div>
          )}

          {hasActiveFilters && (
            <button type="button" className="om-link-btn" onClick={clearFilters}>Reset</button>
          )}
        </div>

        {loading ? (
          <div className="om-loading">
            <div className="om-spinner" />
            <p>Loading orders…</p>
          </div>
        ) : (
          <>
            <div className="om-table-wrap am-desktop-table-only">
              <table className="om-table">
                <thead>
                  <tr>
                    <th>Order</th>
                    <th>Customer</th>
                    <th>Items</th>
                    <th>Destination</th>
                    <th>Payment</th>
                    <th>Fulfillment</th>
                    <th className="om-col-arrow" aria-label="Details" />
                  </tr>
                </thead>
                <tbody>
                  {orders.length === 0 ? (
                    <tr>
                      <td colSpan="7">
                        <div className="om-empty">
                          <FaBoxOpen className="om-empty-icon" />
                          <h3>No orders found</h3>
                          <p>{searchTerm ? `No results for "${searchTerm}".` : 'Try "All time" or adjust your filters.'}</p>
                          {hasActiveFilters && (
                            <button type="button" className="om-btn om-btn-ghost" onClick={clearFilters}>Reset filters</button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ) : orders.map(order => {
                    const items = order.items || [];
                    const first = items[0];
                    const specs = first ? [first.size, first.roast, first.grind].filter(Boolean).join(' · ') : '';
                    const reportedCode = order.paymentReporting?.reported && order.paymentStatus !== 'paid'
                      ? order.paymentReporting.mpesaCode
                      : null;
                    const location = [getTown(order), getCounty(order)].filter(Boolean).join(', ');

                    return (
                      <tr
                        key={order._id}
                        className={`om-row ${selectedOrder?._id === order._id ? 'open' : ''}`}
                        onClick={() => setSelectedOrder(order)}
                      >
                        <td>
                          <div className="om-cell-stack">
                            <span className="om-strong om-mono">#{order.orderNumber}</span>
                            <span className="om-muted">{formatDate(order.createdAt)} · {formatTime(order.createdAt)}</span>
                          </div>
                        </td>
                        <td>
                          <div className="om-customer-row">
                            <span className="om-avatar" aria-hidden="true">
                              {getCustomerName(order).split(/\s+/).slice(0, 2).map(s => s[0]).join('').toUpperCase() || 'G'}
                            </span>
                            <div className="om-cell-stack">
                              <span className="om-strong">{getCustomerName(order)}</span>
                              <span className="om-muted">{getCustomerPhone(order) || '—'}</span>
                            </div>
                          </div>
                        </td>
                        <td>
                          {first ? (
                            <div className="om-item-cell">
                              <div className="om-row-thumb">
                                <img
                                  src={first.image || first.product?.images?.[0]?.url || '/placeholder-coffee.jpg'}
                                  alt=""
                                  onError={e => { e.currentTarget.style.visibility = 'hidden'; }}
                                />
                              </div>
                              <div className="om-cell-stack">
                                <span className="om-item-title">{first.quantity || first.qty || 1}× {first.name}</span>
                                <span className="om-muted">
                                  {specs}
                                  {items.length > 1 && `${specs ? ' · ' : ''}+${items.length - 1} more`}
                                </span>
                              </div>
                            </div>
                          ) : <span className="om-muted">—</span>}
                        </td>
                        <td>
                          <div className="om-cell-stack">
                            <span>{location || '—'}</span>
                            {order.trackingNumber
                              ? <span className="om-muted om-mono">Track #{order.trackingNumber}</span>
                              : <span className="om-muted">Not dispatched</span>}
                          </div>
                        </td>
                        <td>
                          <div className="om-cell-stack">
                            <span className="om-strong">{kes(order.total)}</span>
                            <PaymentStatus status={order.paymentStatus} />
                            {reportedCode && <span className="om-muted om-mono">Code: {reportedCode}</span>}
                          </div>
                        </td>
                        <td>
                          <div className="om-cell-stack">
                            <FulfillmentStatus status={order.fulfillmentStatus} />
                            {order.notes && <span className="om-notes" title={order.notes}>{order.notes}</span>}
                          </div>
                        </td>
                        <td className="om-col-arrow"><FaChevronRight /></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Card List (<640px) */}
            <div className="am-mobile-list om-mobile-list">
              {orders.length === 0 ? (
                <div className="om-empty">
                  <FaBoxOpen className="om-empty-icon" />
                  <h3>No orders found</h3>
                  <p>{searchTerm ? `No results for "${searchTerm}".` : 'Try "All time" or adjust your filters.'}</p>
                  {hasActiveFilters && (
                    <button type="button" className="om-btn om-btn-ghost" onClick={clearFilters}>Reset filters</button>
                  )}
                </div>
              ) : orders.map(order => {
                const items = order.items || [];
                const first = items[0];
                const location = [getTown(order), getCounty(order)].filter(Boolean).join(', ');
                return (
                  <button
                    key={order._id}
                    type="button"
                    className={`am-mobile-card om-m-card ${selectedOrder?._id === order._id ? 'open' : ''}`}
                    onClick={() => setSelectedOrder(order)}
                  >
                    <div className="am-card-top">
                      <div className="om-m-id">
                        <span className="om-strong om-mono">#{order.orderNumber}</span>
                        <span className="om-muted">{formatDate(order.createdAt)} · {formatTime(order.createdAt)}</span>
                      </div>
                      <span className="om-strong am-num">{kes(order.total)}</span>
                    </div>
                    <div className="om-m-mid">
                      <span className="om-m-customer">{getCustomerName(order)}</span>
                      {location && <span className="om-muted">{location}</span>}
                    </div>
                    {first && (
                      <div className="om-m-item">
                        <span>{first.quantity || first.qty || 1}× {first.name}</span>
                        {items.length > 1 && <span className="om-muted">+{items.length - 1} more</span>}
                      </div>
                    )}
                    <div className="am-card-bottom">
                      <div className="om-m-statuses">
                        <PaymentStatus status={order.paymentStatus} />
                        <FulfillmentStatus status={order.fulfillmentStatus} />
                      </div>
                      <FaChevronRight className="om-m-chev" />
                    </div>
                  </button>
                );
              })}
            </div>

            {(() => {
              const totalOrders = pagination.total || orders.length;
              const rangeStart = totalOrders === 0 ? 0 : (filters.page - 1) * 25 + 1;
              const rangeEnd = Math.min(filters.page * 25, totalOrders);
              const totalPages = Math.max(1, pagination.pages || Math.ceil(totalOrders / 25));

              return (
                <footer className="om-table-footer">
                  <span className="om-muted am-num">
                    {totalOrders === 0
                      ? '0 orders'
                      : `Showing ${rangeStart}–${rangeEnd} of ${totalOrders.toLocaleString()}`}
                  </span>
                  <div className="om-pager">
                    <button
                      type="button"
                      className="om-icon-btn"
                      disabled={filters.page <= 1}
                      onClick={() => setFilters(p => ({ ...p, page: p.page - 1 }))}
                      aria-label="Previous page"
                    >
                      <FaChevronLeft />
                    </button>
                    <span className="om-pager-label am-num">{filters.page} / {totalPages}</span>
                    <button
                      type="button"
                      className="om-icon-btn"
                      disabled={filters.page >= totalPages}
                      onClick={() => setFilters(p => ({ ...p, page: p.page + 1 }))}
                      aria-label="Next page"
                    >
                      <FaChevronRight />
                    </button>
                  </div>
                </footer>
              );
            })()}
          </>
        )}
      </section>

      {/* Order Drawer */}
      <AnimatePresence>
        {selectedOrder && (
          <OrderDrawer
            order={selectedOrder}
            onClose={() => setSelectedOrder(null)}
            onUpdate={updateOrderStatus}
            onManualOverride={handleManualOverride}
            onConfirmPayment={handleConfirmPayment}
            onRejectPayment={handleRejectPayment}
            onRefund={handleRefund}
            showNotification={showNotification}
          />
        )}
      </AnimatePresence>
    </div>
  );
};

// ═══════════════════════════════════════════════════════════════
//  ORDER DRAWER
// ═══════════════════════════════════════════════════════════════
const SUGGESTED_MESSAGES = {
  unfulfilled: 'Your order has been confirmed and is being processed by our team.',
  roasting: 'Your beans are being freshly roasted for your order.',
  packed: 'Good news! Your beans have been hand-selected and packed. They are now awaiting dispatch.',
  shipped: 'Your premium selection has departed our farm. Your coffee is on its way to you!',
  delivered: 'The peak of coffee has arrived! Your order has been delivered. We hope you enjoy every sip.',
  returned: 'We noticed your order was returned. Our team will contact you shortly to resolve this.'
};

const REJECTION_QUICK_REASONS = [
  'Transaction code not found on our DTB Paybill statement — please check for typos.',
  'Payment not yet received — please complete the DTB Paybill 516600 transfer first.',
  'Amount received does not match the order total on our bank statement.'
];

const toIntlDigits = (rawPhone) => {
  const digits = String(rawPhone || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('254')) return digits;
  if (digits.startsWith('0')) return `254${digits.slice(1)}`;
  if (digits.length === 9) return `254${digits}`;
  return digits;
};

const buildDirectCustomerMessageLinks = (order, codeToRef) => {
  const intlDigits = toIntlDigits(
    order?.paymentReporting?.customerPhone || order?.contact?.phone || order?.shippingAddress?.phone || order?.user?.phone
  );
  if (!intlDigits) return null;

  const firstName = String(order?.contact?.name || order?.shippingAddress?.firstName || order?.user?.firstName || 'there')
    .trim().split(/\s+/)[0] || 'there';
  const origin = typeof window !== 'undefined' ? window.location.origin : 'https://rerendet-farm.vercel.app';
  const trackLink = `${origin}/track-order/${order?.orderNumber || order?._id}`;
  const codeText = codeToRef ? ` (${codeToRef})` : '';
  const body = `Hi ${firstName}, regarding your Rerendet Coffee Order #${order?.orderNumber} (KES ${Number(order?.total || 0).toLocaleString()}): we could not locate M-Pesa code${codeText} on our DTB Paybill 516600 statement. Please reply with the correct code or update/pay directly here: ${trackLink}`;

  return {
    displayPhone: `+${intlDigits}`,
    smsHref: `sms:+${intlDigits}?body=${encodeURIComponent(body)}`,
    whatsappHref: `https://wa.me/${intlDigits}?text=${encodeURIComponent(body)}`
  };
};

const OrderDrawer = ({ order, onClose, onUpdate, onManualOverride, onConfirmPayment, onRejectPayment, onRefund, showNotification }) => {
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState('overview');
  const [trackingNumber, setTrackingNumber] = useState(order.trackingNumber || '');
  const [message, setMessage] = useState('');
  const [updating, setUpdating] = useState(false);
  const [advancing, setAdvancing] = useState(false);

  const [confirmMpesaCode, setConfirmMpesaCode] = useState(order?.paymentReporting?.mpesaCode || order?.paymentConfirmation?.mpesaCode || '');
  const [confirmAmount, setConfirmAmount] = useState(order?.outstandingBalance || order?.total || '');
  const [confirmingPayment, setConfirmingPayment] = useState(false);
  const [showRejectPanel, setShowRejectPanel] = useState(false);
  const [rejectReason, setRejectReason] = useState(REJECTION_QUICK_REASONS[0]);
  const [rejectingPayment, setRejectingPayment] = useState(false);

  const [showOverrideForm, setShowOverrideForm] = useState(false);
  const [overrideReason, setOverrideReason] = useState('');
  const [overrideRef, setOverrideRef] = useState('');
  const [overrideMethod, setOverrideMethod] = useState('MPESA');
  const [showRefundForm, setShowRefundForm] = useState(false);
  const [refundReason, setRefundReason] = useState('');
  const [submittingAction, setSubmittingAction] = useState(false);

  const ps = order.paymentStatus || 'pending';
  const isPaybillOrder = order.paymentMethod === 'paybill' || order.paymentReporting?.reported;
  const isPaybillUnpaid = isPaybillOrder && ps !== 'paid';
  const isCancelled = order.orderStatus === 'cancelled';
  const nextStage = NEXT_FULFILLMENT_STAGE[order.fulfillmentStatus || 'unfulfilled'];
  const needsTrackingNumber = nextStage?.status === 'shipped';
  const hasValidTrackingNumber = /^\d{4}$/.test(trackingNumber);
  const isRoastLocked = ps !== 'paid' && nextStage && ['roasting', 'packed', 'shipped', 'out_for_delivery'].includes(nextStage.status);
  const advanceBlocked = isRoastLocked || isPaybillUnpaid;

  const totalPaid = (order.paymentConfirmations || []).reduce((s, c) => s + (Number(c.amountReceived) || 0), 0)
    || order.paymentConfirmation?.amountReceived || 0;
  const remainingBalance = Math.max(0, (order.total || 0) - totalPaid);

  const customerPhone = getCustomerPhone(order);
  const customerEmail = getCustomerEmail(order);
  const whatsappDigits = toIntlDigits(customerPhone);

  useEffect(() => {
    if (!order) return;
    setTrackingNumber(order.trackingNumber || '');
    const prevPaid = (order.paymentConfirmations || []).reduce((s, c) => s + (Number(c.amountReceived) || 0), 0);
    const remaining = Math.max(0, (order.total || 0) - prevPaid);
    setConfirmAmount(remaining > 0 ? remaining : order.total || '');
    setConfirmMpesaCode(order.paymentReporting?.mpesaCode || order.paymentConfirmation?.mpesaCode || '');
  }, [order]);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const copyOrderNumber = () => {
    if (navigator?.clipboard) {
      navigator.clipboard.writeText(order.orderNumber);
      showNotification?.(`Copied #${order.orderNumber}`, 'info');
    }
  };

  const changePaymentStatus = async (next, confirmText) => {
    if (!window.confirm(confirmText)) return;
    setUpdating(true);
    try {
      await onUpdate(order._id, { paymentStatus: next });
    } finally {
      setUpdating(false);
    }
  };

  const advanceOrder = async () => {
    if (advanceBlocked || !nextStage || (needsTrackingNumber && !hasValidTrackingNumber)) return;
    setAdvancing(true);
    try {
      const updated = await onUpdate(order._id, {
        fulfillmentStatus: nextStage.status,
        paymentStatus: order.paymentStatus,
        trackingNumber,
        message: message.trim() || SUGGESTED_MESSAGES[nextStage.status] || ''
      });
      if (updated) setMessage('');
    } finally {
      setAdvancing(false);
    }
  };

  const markReturned = async () => {
    if (!window.confirm(`Mark order #${order.orderNumber} as returned?`)) return;
    setUpdating(true);
    try {
      await onUpdate(order._id, {
        fulfillmentStatus: 'returned',
        paymentStatus: order.paymentStatus,
        message: SUGGESTED_MESSAGES.returned
      });
    } finally {
      setUpdating(false);
    }
  };

  const whatsappText = isPaybillUnpaid
    ? `Hi ${order.shippingAddress?.firstName || order.user?.firstName || 'there'}, regarding your order #${order.orderNumber} for KES ${order.total?.toLocaleString()}. Please complete payment via DTB M-Pesa Paybill: Business No: 516600, Account No: 934558 (Ref: #${order.orderNumber}), Amount: KES ${order.total?.toLocaleString()}. Reply with your M-Pesa confirmation code once sent!`
    : `Hi ${order.shippingAddress?.firstName || order.user?.firstName || 'there'}, regarding your Rerendet Coffee order #${order.orderNumber}...`;

  const showAdvance = nextStage && order.fulfillmentStatus !== 'returned' && !isCancelled;
  const paymentNeedsAttention = isPaybillUnpaid && !isCancelled;

  return (
    <>
      <motion.div
        className="om-drawer-backdrop"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        onClick={onClose}
      />
      <motion.aside
        className="om-drawer"
        role="dialog"
        aria-label={`Order ${order.orderNumber}`}
        initial={{ x: '100%' }}
        animate={{ x: 0 }}
        exit={{ x: '100%' }}
        transition={{ type: 'spring', damping: 32, stiffness: 300 }}
      >
        {/* Header */}
        <div className="om-drawer-header">
          <div className="om-drawer-heading">
            <div className="om-drawer-title-row">
              <h2>#{order.orderNumber}</h2>
              <button className="om-icon-btn" onClick={copyOrderNumber} title="Copy order number" aria-label="Copy order number">
                <FaCopy />
              </button>
            </div>
            <p className="om-muted">
              {formatDateTime(order.createdAt)} · <strong className="om-strong">{kes(order.total)}</strong>
            </p>
            <div className="om-drawer-statuses">
              <PaymentStatus status={ps} />
              <FulfillmentStatus status={order.fulfillmentStatus} />
              {isCancelled && <StatusText tone="red" label="Cancelled" />}
            </div>
          </div>
          <div className="om-drawer-header-actions">
            <button
              className="om-btn om-btn-ghost om-btn-sm"
              onClick={() => navigate(`/admin/transactions?search=${order.orderNumber}`)}
            >
              <FaExternalLinkAlt /> Ledger
            </button>
            <button className="om-icon-btn" onClick={onClose} aria-label="Close">
              <FaTimes />
            </button>
          </div>
        </div>

        {/* 5-Step Progress */}
        <div className="om-drawer-progress">
          <FulfillPipeline status={order.fulfillmentStatus} />
        </div>

        {/* Next Step Bar */}
        {showAdvance && (
          <div className="om-next-step">
            <div className="om-next-step-head">
              <div>
                <span className="om-eyebrow">Next step</span>
                <strong>{nextStage.label}</strong>
              </div>
              <button
                type="button"
                className="om-btn om-btn-primary"
                disabled={advancing || advanceBlocked || (needsTrackingNumber && !hasValidTrackingNumber)}
                onClick={advanceOrder}
              >
                {advancing ? 'Updating…' : nextStage.buttonLabel} <FaArrowRight />
              </button>
            </div>

            {advanceBlocked ? (
              <p className="om-next-step-note">
                <FaLock /> Confirm payment first — orders stay locked until paid.
                {paymentNeedsAttention && (
                  <button type="button" className="om-link-btn" onClick={() => setActiveTab('payment')}>Go to payment</button>
                )}
              </p>
            ) : (
              <div className="om-next-step-fields">
                {needsTrackingNumber && (
                  <label className="om-field om-field-tracking">
                    <span>4-digit tracking ID</span>
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={4}
                      value={trackingNumber}
                      onChange={e => setTrackingNumber(e.target.value.replace(/\D/g, '').slice(0, 4))}
                      placeholder="e.g. 2345"
                    />
                  </label>
                )}
                <label className="om-field">
                  <span>Customer note (optional)</span>
                  <input
                    type="text"
                    value={message}
                    onChange={e => setMessage(e.target.value)}
                    placeholder="Uses standard update email if left blank"
                  />
                </label>
              </div>
            )}
          </div>
        )}

        {/* Tabs */}
        <div className="om-drawer-tabs" role="tablist">
          {[
            { id: 'overview', label: 'Overview' },
            { id: 'payment', label: 'Payment' },
            { id: 'activity', label: 'Activity' },
          ].map(tab => (
            <button
              key={tab.id}
              role="tab"
              aria-selected={activeTab === tab.id}
              className={`om-drawer-tab ${activeTab === tab.id ? 'active' : ''}`}
              onClick={() => setActiveTab(tab.id)}
            >
              {tab.label}
              {tab.id === 'payment' && paymentNeedsAttention && <span className="om-attention-dot" />}
            </button>
          ))}
        </div>

        {/* Body */}
        <div className="om-drawer-body">
          {activeTab === 'overview' && (
            <div className="om-pane">
              <section className="om-card-block">
                <div className="om-section-head">
                  <h3>Customer</h3>
                  {whatsappDigits && (
                    <a
                      href={`https://wa.me/${whatsappDigits}?text=${encodeURIComponent(whatsappText)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="om-btn om-btn-ghost om-btn-sm"
                    >
                      <FaWhatsapp /> WhatsApp
                    </a>
                  )}
                </div>
                <dl className="om-dl">
                  <div><dt>Name</dt><dd>{getCustomerName(order, 'Guest customer')}</dd></div>
                  <div><dt>Phone</dt><dd>{customerPhone ? <a href={`tel:${customerPhone}`}>{customerPhone}</a> : '—'}</dd></div>
                  <div><dt>Email</dt><dd>{customerEmail ? <a href={`mailto:${customerEmail}`}>{customerEmail}</a> : '—'}</dd></div>
                  <div><dt>Address</dt><dd>{[getAddress(order), getTown(order), getSubCounty(order), getCounty(order)].filter(Boolean).join(', ') || '—'}</dd></div>
                </dl>
              </section>

              <section className="om-card-block">
                <div className="om-section-head">
                  <h3>Items</h3>
                  <span className="om-muted">{order.items?.length || 0} {order.items?.length === 1 ? 'item' : 'items'}</span>
                </div>
                <ul className="om-items">
                  {order.items?.map((item, i) => (
                    <li key={i} className="om-item">
                      <div className="om-item-thumb">
                        <img
                          src={item.image || item.product?.images?.[0]?.url || '/placeholder-coffee.jpg'}
                          alt=""
                          onError={e => { e.currentTarget.style.visibility = 'hidden'; }}
                        />
                      </div>
                      <div className="om-item-info">
                        <span className="om-strong">{item.name}</span>
                        <span className="om-muted">{[item.size, item.roast, item.grind].filter(Boolean).join(' · ') || '—'}</span>
                      </div>
                      <div className="om-item-price">
                        <span className="om-muted">{item.quantity} × {kes(item.price)}</span>
                        <span className="om-strong">{kes((item.price || 0) * (item.quantity || 0))}</span>
                      </div>
                    </li>
                  ))}
                </ul>
                <div className="om-totals">
                  <div><span>Subtotal</span><span>{kes(order.subtotal)}</span></div>
                  <div><span>Delivery</span><span>{kes(order.shippingCost)}</span></div>
                  {order.discount > 0 && <div><span>Discount</span><span>−{kes(order.discount)}</span></div>}
                  {order.tax > 0 && <div><span>Tax</span><span>{kes(order.tax)}</span></div>}
                  <div className="om-totals-grand"><span>Total</span><span>{kes(order.total)}</span></div>
                </div>
              </section>

              <section className="om-card-block">
                <h3>Order Info</h3>
                <dl className="om-dl">
                  <div><dt>Tracking</dt><dd className="om-mono">{order.trackingNumber || '—'}</dd></div>
                  <div><dt>Channel</dt><dd>{paymentMethodLabel(order)}</dd></div>
                  <div><dt>Notes</dt><dd>{order.notes || '—'}</dd></div>
                </dl>
              </section>
            </div>
          )}

          {activeTab === 'payment' && (
            <div className="om-pane">
              <section className="om-card-block">
                <h3>Payment Summary</h3>
                <dl className="om-dl">
                  <div><dt>Status</dt><dd><PaymentStatus status={ps} /></dd></div>
                  <div><dt>Method</dt><dd>{paymentMethodLabel(order)}</dd></div>
                  <div><dt>Order total</dt><dd>{kes(order.total)}</dd></div>
                  {totalPaid > 0 && <div><dt>Received</dt><dd>{kes(totalPaid)}</dd></div>}
                  {ps === 'partially_paid' && <div><dt>Balance due</dt><dd className="om-text-danger">{kes(remainingBalance)}</dd></div>}
                </dl>
              </section>

              {ps !== 'paid' && (order.paymentReporting?.reported || (order.paymentReporting?.rejectionCount || 0) > 0) && (() => {
                const rejectionCount = Number(order.paymentReporting?.rejectionCount || 0);
                const maxAttempts = 3;
                const reported = order.paymentReporting?.reported;
                const relevantCode = order.paymentReporting?.mpesaCode || order.paymentReporting?.lastRejectedCode || '';
                const directLinks = buildDirectCustomerMessageLinks(order, relevantCode);

                return (
                  <section className="om-callout om-callout-warn">
                    <div className="om-callout-head">
                      <strong>{reported ? 'Customer reported a payment' : 'Waiting for corrected M-Pesa code'}</strong>
                      <span className="om-muted">
                        {reported ? `Attempt ${Math.min(maxAttempts, rejectionCount + 1)} of ${maxAttempts}` : `${rejectionCount}/${maxAttempts} rejected`}
                      </span>
                    </div>
                    <dl className="om-dl om-dl-compact">
                      {reported ? (
                        <>
                          <div><dt>Code</dt><dd className="om-mono">{order.paymentReporting.mpesaCode || 'Not provided'}</dd></div>
                          <div><dt>Reported</dt><dd>{formatDateTime(order.paymentReporting.reportedAt)}</dd></div>
                          {order.paymentReporting.customerPhone && <div><dt>Phone</dt><dd>{order.paymentReporting.customerPhone}</dd></div>}
                          {order.paymentReporting.notes && <div><dt>Note</dt><dd>“{order.paymentReporting.notes}”</dd></div>}
                        </>
                      ) : (
                        <>
                          <div><dt>Last code</dt><dd className="om-mono">{order.paymentReporting?.lastRejectedCode || '—'}</dd></div>
                          {order.paymentReporting?.lastRejectionReason && <div><dt>Reason</dt><dd>{order.paymentReporting.lastRejectionReason}</dd></div>}
                        </>
                      )}
                    </dl>
                    {Array.isArray(order.paymentReporting?.rejectedHistory) && order.paymentReporting.rejectedHistory.length > 0 && (
                      <div className="om-history">
                        <span className="om-eyebrow">Rejected codes</span>
                        <ul>
                          {order.paymentReporting.rejectedHistory.map((item, idx) => (
                            <li key={idx}>
                              <span><span className="om-mono">{item.mpesaCode}</span> — {item.reason}</span>
                              <span className="om-muted">{formatDateTime(item.rejectedAt)}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {directLinks && (
                      <div className="om-callout-actions">
                        <span className="om-muted">{directLinks.displayPhone}</span>
                        <div className="om-btn-row">
                          <a href={directLinks.smsHref} className="om-btn om-btn-ghost om-btn-sm"><FaSms /> SMS</a>
                          <a href={directLinks.whatsappHref} target="_blank" rel="noopener noreferrer" className="om-btn om-btn-ghost om-btn-sm"><FaWhatsapp /> WhatsApp</a>
                        </div>
                      </div>
                    )}
                  </section>
                );
              })()}

              {isPaybillUnpaid && !isCancelled && (
                <section className="om-card-block">
                  <h3>Verify Paybill Payment</h3>
                  <p className="om-help">Match against DTB Paybill 516600 (Acc 934558). Enter the confirmed statement code below.</p>
                  <div className="om-form-grid">
                    <label className="om-field">
                      <span>M-Pesa code</span>
                      <input
                        type="text"
                        placeholder="e.g. QK876XYZ20"
                        value={confirmMpesaCode}
                        onChange={e => setConfirmMpesaCode(e.target.value.toUpperCase())}
                        className="om-mono"
                      />
                    </label>
                    <label className="om-field">
                      <span>Amount (KES)</span>
                      <input
                        type="number"
                        placeholder={String(order.total || '')}
                        value={confirmAmount}
                        onChange={e => setConfirmAmount(e.target.value)}
                      />
                    </label>
                  </div>
                  <div className="om-btn-row">
                    <button
                      type="button"
                      className="om-btn om-btn-success"
                      disabled={confirmingPayment || rejectingPayment || !String(confirmMpesaCode).trim() || !confirmAmount}
                      onClick={async () => {
                        setConfirmingPayment(true);
                        await onConfirmPayment(order._id, {
                          mpesaCode: String(confirmMpesaCode).trim().toUpperCase(),
                          amountReceived: parseFloat(confirmAmount)
                        });
                        setConfirmingPayment(false);
                      }}
                    >
                      {confirmingPayment ? 'Confirming…' : 'Confirm & issue receipt'}
                    </button>
                    {order.paymentReporting?.reported && onRejectPayment && (
                      <button
                        type="button"
                        className="om-btn om-btn-danger-ghost"
                        onClick={() => setShowRejectPanel(prev => !prev)}
                        disabled={confirmingPayment || rejectingPayment}
                      >
                        {showRejectPanel ? 'Cancel' : 'Reject code'}
                      </button>
                    )}
                  </div>

                  {showRejectPanel && order.paymentReporting?.reported && onRejectPayment && (() => {
                    const priorRejects = Number(order.paymentReporting?.rejectionCount || 0);
                    const remainingAfterThis = Math.max(0, 3 - (priorRejects + 1));
                    const willAutoCancel = remainingAfterThis === 0;

                    return (
                      <div className="om-subpanel">
                        <div className="om-subpanel-head">
                          <strong>Reject <span className="om-mono">{order.paymentReporting.mpesaCode}</span></strong>
                          <span className={willAutoCancel ? 'om-text-danger' : 'om-muted'}>
                            {willAutoCancel ? '3rd strike — auto-cancels order' : `${remainingAfterThis} left after this`}
                          </span>
                        </div>
                        <div className="om-choice-list">
                          {REJECTION_QUICK_REASONS.map((preset, idx) => (
                            <button
                              key={idx}
                              type="button"
                              className={`om-choice ${rejectReason === preset ? 'selected' : ''}`}
                              onClick={() => setRejectReason(preset)}
                            >
                              {preset}
                            </button>
                          ))}
                        </div>
                        <label className="om-field">
                          <span>Reason sent to customer</span>
                          <input type="text" value={rejectReason} onChange={e => setRejectReason(e.target.value)} />
                        </label>
                        <div className="om-btn-row">
                          <button
                            type="button"
                            className={`om-btn ${willAutoCancel ? 'om-btn-danger' : 'om-btn-warn'}`}
                            disabled={rejectingPayment || !rejectReason.trim()}
                            onClick={async () => {
                              setRejectingPayment(true);
                              const ok = await onRejectPayment(order._id, { reason: rejectReason.trim(), cancelImmediately: false });
                              setRejectingPayment(false);
                              if (ok) setShowRejectPanel(false);
                            }}
                          >
                            {rejectingPayment ? 'Processing…' : willAutoCancel ? 'Reject & cancel' : 'Reject & email'}
                          </button>
                          {!willAutoCancel && (
                            <button
                              type="button"
                              className="om-btn om-btn-danger-ghost"
                              disabled={rejectingPayment || !rejectReason.trim()}
                              onClick={async () => {
                                if (!window.confirm(`Cancel Order #${order.orderNumber} now and release stock?`)) return;
                                setRejectingPayment(true);
                                const ok = await onRejectPayment(order._id, { reason: rejectReason.trim(), cancelImmediately: true });
                                setRejectingPayment(false);
                                if (ok) setShowRejectPanel(false);
                              }}
                            >
                              Reject & cancel now
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })()}
                </section>
              )}

              {order.paymentMethod === 'cod' && ps !== 'paid' && (
                <section className="om-card-block">
                  <h3>Cash on Delivery</h3>
                  <p className="om-help">Confirm once the courier has collected cash.</p>
                  <button type="button" className="om-btn om-btn-success" onClick={() => onConfirmPayment(order._id, { amountReceived: order.total })}>
                    Confirm cash collected
                  </button>
                </section>
              )}

              {((order.paymentConfirmations && order.paymentConfirmations.length > 0) || order.paymentConfirmation?.mpesaCode) && (
                <section className="om-card-block">
                  <div className="om-section-head">
                    <h3>Verified Payments</h3>
                    {order.receipt?.receiptNumber && <span className="om-muted om-mono">{formatOfficialReceiptNo(order)}</span>}
                  </div>
                  <ul className="om-records">
                    {(Array.isArray(order.paymentConfirmations) && order.paymentConfirmations.length > 0
                      ? order.paymentConfirmations
                      : [order.paymentConfirmation]
                    ).map((conf, idx) => (
                      <li key={idx}>
                        <div>
                          <span className="om-mono om-strong">{conf.mpesaCode || '—'}</span>
                          <span className="om-muted">
                            {conf.confirmedAt ? formatDateTime(conf.confirmedAt) : 'Verified'}
                            {conf.receiptNumber ? ` · ${conf.receiptNumber}` : ''}
                          </span>
                        </div>
                        <span className="om-text-success om-strong">{kes(conf.amountReceived)}</span>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {(ps === 'paid' || order.receipt?.receiptNumber) && (
                <a
                  href={`/api/admin/orders/${order._id}/receipt`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="om-btn om-btn-ghost om-btn-block"
                >
                  <FaFileAlt /> Download Official Receipt (PDF)
                </a>
              )}

              <section className="om-card-block">
                <h3>Actions</h3>
                {ps === 'paid' && <p className="om-help">Payment is confirmed and locked. Issue a refund if returning money.</p>}
                {ps === 'refunded' && <p className="om-help">This payment has been refunded.</p>}
                <div className="om-action-list">
                  {!['paid', 'refunded'].includes(ps) && !showOverrideForm && (
                    <button type="button" className="om-action-row" onClick={() => setShowOverrideForm(true)}>
                      <span><strong>Mark as paid manually</strong><span className="om-muted">Direct bank transfer or cash at roastery</span></span>
                      <FaChevronRight />
                    </button>
                  )}

                  {showOverrideForm && (
                    <div className="om-subpanel">
                      <div className="om-subpanel-head"><strong>Manual payment override</strong></div>
                      <label className="om-field">
                        <span>Reason</span>
                        <input type="text" value={overrideReason} onChange={e => setOverrideReason(e.target.value)} placeholder="e.g. Direct bank transfer received" />
                      </label>
                      <div className="om-form-grid">
                        <label className="om-field">
                          <span>Reference</span>
                          <input type="text" value={overrideRef} onChange={e => setOverrideRef(e.target.value)} placeholder="M-Pesa / Bank ref" />
                        </label>
                        <label className="om-field">
                          <span>Channel</span>
                          <select value={overrideMethod} onChange={e => setOverrideMethod(e.target.value)}>
                            <option value="MPESA">M-Pesa Paybill</option>
                            <option value="BANK_TRANSFER">Bank transfer</option>
                            <option value="CASH">Cash at roastery</option>
                          </select>
                        </label>
                      </div>
                      <div className="om-btn-row">
                        <button
                          type="button"
                          className="om-btn om-btn-success"
                          disabled={submittingAction || !overrideReason.trim()}
                          onClick={async () => {
                            setSubmittingAction(true);
                            const ok = await onManualOverride(order._id, { reason: overrideReason, referenceId: overrideRef, method: overrideMethod });
                            setSubmittingAction(false);
                            if (ok) { setShowOverrideForm(false); setOverrideReason(''); setOverrideRef(''); }
                          }}
                        >
                          {submittingAction ? 'Saving…' : 'Mark as paid'}
                        </button>
                        <button type="button" className="om-btn om-btn-ghost" onClick={() => setShowOverrideForm(false)}>Cancel</button>
                      </div>
                    </div>
                  )}

                  {(ps === 'paid' || ps === 'partially_paid') && !showRefundForm && (
                    <button type="button" className="om-action-row" onClick={() => setShowRefundForm(true)}>
                      <span><strong>{ps === 'partially_paid' ? `Refund ${kes(order.totalPaid || totalPaid)} & cancel` : 'Issue refund'}</strong><span className="om-muted">Refund via original payment channel</span></span>
                      <FaChevronRight />
                    </button>
                  )}

                  {showRefundForm && (
                    <div className="om-subpanel">
                      <div className="om-subpanel-head"><strong>Issue refund</strong></div>
                      <label className="om-field">
                        <span>Reason</span>
                        <input type="text" value={refundReason} onChange={e => setRefundReason(e.target.value)} placeholder="e.g. Out of stock or customer cancelled" />
                      </label>
                      <div className="om-btn-row">
                        <button
                          type="button"
                          className="om-btn om-btn-danger"
                          disabled={submittingAction || !refundReason.trim()}
                          onClick={async () => {
                            setSubmittingAction(true);
                            const ok = await onRefund(order._id, { reason: refundReason, forceManual: false });
                            setSubmittingAction(false);
                            if (ok) { setShowRefundForm(false); setRefundReason(''); }
                          }}
                        >
                          {submittingAction ? 'Processing…' : 'Confirm refund'}
                        </button>
                        <button type="button" className="om-btn om-btn-ghost" onClick={() => setShowRefundForm(false)}>Cancel</button>
                      </div>
                    </div>
                  )}

                  {['pending', 'payment_reported', 'partially_paid'].includes(ps) && (
                    <button
                      type="button"
                      className="om-action-row"
                      disabled={updating}
                      onClick={() => changePaymentStatus('failed', `Mark payment for #${order.orderNumber} as failed?`)}
                    >
                      <span><strong>Mark payment as failed</strong><span className="om-muted">Payment did not go through</span></span>
                      <FaChevronRight />
                    </button>
                  )}

                  {['failed', 'expired'].includes(ps) && (
                    <button
                      type="button"
                      className="om-action-row"
                      disabled={updating}
                      onClick={() => changePaymentStatus('pending', `Reopen #${order.orderNumber} as pending?`)}
                    >
                      <span><strong>Reopen as pending</strong><span className="om-muted">Allow customer to pay again</span></span>
                      <FaChevronRight />
                    </button>
                  )}

                  {order.fulfillmentStatus !== 'returned' && !isCancelled && (
                    <button type="button" className="om-action-row om-action-danger" disabled={updating} onClick={markReturned}>
                      <span><strong>{updating ? 'Updating…' : 'Mark as returned'}</strong><span className="om-muted">Stops fulfillment for this order</span></span>
                      <FaChevronRight />
                    </button>
                  )}
                </div>
              </section>
            </div>
          )}

          {activeTab === 'activity' && (
            <div className="om-pane">
              <section className="om-card-block">
                <h3>Activity Log</h3>
                {order.orderEvents?.length > 0 ? (
                  <ol className="om-timeline">
                    {order.orderEvents.slice().reverse().map((event, i) => {
                      const label = PAYMENT_STATUS[event.status]?.label || FULFILLMENT_CONFIG[event.status]?.label || event.status;
                      return (
                        <li key={i} className="om-timeline-item">
                          <span className="om-timeline-dot" />
                          <div className="om-timeline-body">
                            <div className="om-timeline-head">
                              <span className="om-strong">{label}</span>
                              <span className="om-muted">{formatDateTime(event.timestamp)}</span>
                            </div>
                            {event.note && <p>{event.note}</p>}
                          </div>
                        </li>
                      );
                    })}
                  </ol>
                ) : (
                  <p className="om-help">No activity recorded yet.</p>
                )}
              </section>
            </div>
          )}
        </div>

        {/* Mobile Sticky Thumb-Zone Action Bar */}
        {showAdvance && (
          <div className="am-sticky-bar om-drawer-mobile-bar">
            {advanceBlocked ? (
              <button
                type="button"
                className="om-btn om-btn-primary om-m-full-btn"
                onClick={() => setActiveTab('payment')}
              >
                Confirm payment first
              </button>
            ) : (
              <button
                type="button"
                className="om-btn om-btn-primary om-m-full-btn"
                disabled={advancing || (needsTrackingNumber && !hasValidTrackingNumber)}
                onClick={advanceOrder}
              >
                {advancing ? 'Updating…' : nextStage.buttonLabel} <FaArrowRight />
              </button>
            )}
          </div>
        )}
      </motion.aside>
    </>
  );
};

export default OrdersManagement;
