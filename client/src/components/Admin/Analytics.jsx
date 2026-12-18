// src/components/Admin/Analytics.jsx
import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  FaShoppingCart, FaUsers, FaBox, FaSync,
  FaArrowUp, FaArrowDown, FaMinus, FaMoneyBillWave,
  FaCheckCircle, FaDownload, FaExclamationTriangle,
  FaCreditCard, FaTimesCircle, FaUndo, FaUserPlus,
  FaUserCheck, FaChevronRight, FaSlidersH, FaBalanceScale,
  FaClock
} from 'react-icons/fa';
import {
  LineChart, Line, BarChart, Bar, PieChart, Pie, Cell,
  XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer
} from 'recharts';
import {
  getSalesAnalytics,
  getFunnelReport,
  getAbandonedCartsReport,
  getPaymentsReport,
  getCustomersReport,
  getInventoryReport,
  getCouponsReport,
  getMpesaFailureReasons,
  getReconciliationReport,
  exportOrdersCSV,
  exportCustomersCSV
} from '../../api/api';
import ReportsManagement from './ReportsManagement';
import './Analytics.css';

/* ─── Helpers ─────────────────────────────────────────────────── */
const fmt = (n) => Number(n || 0).toLocaleString();
const fmtKes = (n) => `KES ${fmt(Math.round(n || 0))}`;
const fmtPct = (n) => `${Number(n || 0).toFixed(1)}%`;

const COLORS = ['#D4AF37', '#3b82f6', '#10b981', '#8b5cf6', '#f59e0b', '#ec4899', '#06b6d4', '#ef4444'];

const TIMEFRAMES = [
  { value: '7d', label: '7d' },
  { value: '30d', label: '30d' },
  { value: '90d', label: '90d' },
  { value: '1y', label: '1y' },
  { value: 'all', label: 'All' },
  { value: 'custom', label: 'Custom' },
];

const MAIN_SECTIONS = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'sales', label: 'Sales' },
  { id: 'customers', label: 'Customers' },
  { id: 'payments', label: 'Payments' },
  { id: 'inventory', label: 'Inventory' },
  { id: 'statements', label: 'Statements' },
];

const TTP = {
  contentStyle: {
    background: '#1a1714',
    border: '1px solid rgba(212,175,55,0.25)',
    borderRadius: '10px',
    padding: '10px 14px',
  },
  itemStyle: { color: '#f5f0e8', fontWeight: 600, fontSize: '13px' },
  labelStyle: { color: '#a8a29e', fontWeight: 600, fontSize: '12px' },
};

const STORAGE_KEY = 'rerendet_admin_reports_filter_v1';

const loadSavedFilter = () => {
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        period: parsed.period || '30d',
        from: parsed.from || '',
        to: parsed.to || ''
      };
    }
  } catch { }
  return { period: '30d', from: '', to: '' };
};

const downloadBlob = (content, filename) => {
  const url = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8;' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
};

const toCsv = (headers, rows) => {
  const escape = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  return [headers.map(escape).join(','), ...rows.map(r => r.map(escape).join(','))].join('\n');
};

const formatDateShort = (raw) => {
  if (!raw) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(raw))) {
    const [y, m, d] = String(raw).split('-').map(Number);
    return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }
  return new Date(raw).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
};

/* ─── Reusable UI Blocks ──────────────────────────────────────── */
const ChartBox = ({ height = 280, children }) => (
  <div style={{ width: '100%', height: `${height}px`, position: 'relative' }}>
    <ResponsiveContainer width="100%" height="100%">
      {children}
    </ResponsiveContainer>
  </div>
);

const TrendPill = ({ trend, invert = false }) => {
  if (trend === undefined || trend === null) return null;
  const n = Number(trend);
  const isGood = invert ? n < 0 : n > 0;
  const isBad = invert ? n > 0 : n < 0;
  const cls = n === 0 ? 'neutral' : isGood ? 'up' : isBad ? 'down' : 'neutral';
  return (
    <span className={`an-trend ${cls}`}>
      {n > 0 ? <FaArrowUp /> : n < 0 ? <FaArrowDown /> : <FaMinus />}
      {Math.abs(n).toFixed(1)}%
    </span>
  );
};

const StatCard = ({ icon, label, value, trend, invertTrend = false, color = '#D4AF37', sub, onClick }) => (
  <div
    className={`an-stat-card${onClick ? ' an-clickable' : ''}`}
    style={{ '--accent': color }}
    onClick={onClick}
    role={onClick ? 'button' : undefined}
    tabIndex={onClick ? 0 : undefined}
    onKeyDown={onClick ? (e) => { if (e.key === 'Enter' || e.key === ' ') onClick(); } : undefined}
  >
    <div className="an-stat-icon" style={{ background: `${color}1f`, color }}>
      {icon}
    </div>
    <div className="an-stat-body">
      <p className="an-stat-label">{label}</p>
      <p className="an-stat-value">{value}</p>
      <div className="an-stat-footer">
        <TrendPill trend={trend} invert={invertTrend} />
        {sub && <span className="an-stat-sub">{sub}</span>}
      </div>
    </div>
  </div>
);

const Panel = ({ title, subtitle, action, children, className = '' }) => (
  <div className={`an-chart-card ${className}`}>
    <div className="an-chart-header">
      <div>
        <h3 className="an-chart-title">{title}</h3>
        {subtitle && <div className="an-chart-subtitle">{subtitle}</div>}
      </div>
      {action}
    </div>
    <div className="an-chart-body">{children}</div>
  </div>
);

const Empty = ({ msg }) => (
  <div className="an-empty-state">
    <p>{msg}</p>
  </div>
);

const TabLoader = () => (
  <div className="an-loading-screen" style={{ height: '36vh' }}>
    <div className="an-spinner" />
    <p>Loading report…</p>
  </div>
);

/* ═══════════════════════════════════════════════════════════════
   MAIN REPORTS COMPONENT
═══════════════════════════════════════════════════════════════ */
const Analytics = () => {
  const navigate = useNavigate();

  const [activeSection, setActiveSection] = useState('dashboard');
  const [advancedSubTab, setAdvancedSubTab] = useState('funnel'); // 'funnel' | 'abandoned'

  // Persistent global date filter
  const initialFilter = loadSavedFilter();
  const [timeframe, setTimeframe] = useState(initialFilter.period);
  const [customFrom, setCustomFrom] = useState(initialFilter.from);
  const [customTo, setCustomTo] = useState(initialFilter.to);
  const [appliedCustom, setAppliedCustom] = useState({
    from: initialFilter.from,
    to: initialFilter.to
  });

  // Loading, refresh, error & timestamps
  const [initialLoading, setInitialLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState(null);
  const [lastUpdated, setLastUpdated] = useState(null);

  // Data per section
  const [salesDataPayload, setSalesDataPayload] = useState(null);
  const [coupons, setCoupons] = useState(null);
  const [customers, setCustomers] = useState(null);
  const [payments, setPayments] = useState(null);
  const [mpesaFailures, setMpesaFailures] = useState(null);
  const [abandoned, setAbandoned] = useState(null);
  const [reconciliation, setReconciliation] = useState(null);
  const [showReconciliation, setShowReconciliation] = useState(false);
  const [inventory, setInventory] = useState(null);
  const [funnel, setFunnel] = useState(null);
  const [showAllProducts, setShowAllProducts] = useState(false);

  const fetchedCache = useRef(new Set());

  // Persist date filter in sessionStorage
  useEffect(() => {
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify({
        period: timeframe,
        from: appliedCustom.from,
        to: appliedCustom.to
      }));
    } catch { }
  }, [timeframe, appliedCustom]);

  // Build query params from global date filter
  const buildFilterParams = useCallback(() => {
    if (timeframe === 'custom' && (appliedCustom.from || appliedCustom.to)) {
      const p = {};
      if (appliedCustom.from) p.from = appliedCustom.from;
      if (appliedCustom.to) p.to = appliedCustom.to;
      return p;
    }
    return { period: timeframe === 'custom' ? '30d' : timeframe };
  }, [timeframe, appliedCustom]);

  const filterKey = timeframe === 'custom'
    ? `custom:${appliedCustom.from}:${appliedCustom.to}`
    : timeframe;

  /* ── Load Dashboard / Sales primary data (1 request) ── */
  const loadSalesOverview = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else if (!salesDataPayload) setInitialLoading(true);
    setError(null);

    try {
      const res = await getSalesAnalytics(buildFilterParams());
      setSalesDataPayload(res?.data?.success ? res.data.data : {});
      setLastUpdated(new Date());
      fetchedCache.current.add(`sales:${filterKey}`);
    } catch (e) {
      const msg = e?.response?.data?.message || e.message || 'Unknown error';
      setError(`Failed to load sales report: ${msg}`);
      setSalesDataPayload(prev => prev || {});
    } finally {
      setInitialLoading(false);
      setRefreshing(false);
    }
  }, [buildFilterParams, filterKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // Fetch Dashboard/Sales when filter changes
  useEffect(() => {
    loadSalesOverview(false);
  }, [filterKey]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ── Load per-section data lazily, respecting global filter ── */
  const loadSectionData = useCallback(async (section, isManualRefresh = false) => {
    if (section === 'dashboard' || section === 'statements') return;
    const key = `${section === 'advanced' ? `advanced:${advancedSubTab}` : section}:${section === 'inventory' ? 'all' : filterKey}`;
    if (!isManualRefresh && fetchedCache.current.has(key)) return;

    if (isManualRefresh) setRefreshing(true);
    setError(null);

    try {
      const params = buildFilterParams();

      if (section === 'sales') {
        const [salesRes, coupRes] = await Promise.all([
          fetchedCache.current.has(`sales:${filterKey}`) && !isManualRefresh
            ? Promise.resolve(null)
            : getSalesAnalytics(params),
          getCouponsReport(params)
        ]);
        if (salesRes?.data?.success) setSalesDataPayload(salesRes.data.data);
        setCoupons(coupRes?.data?.success ? coupRes.data.data : {});
      } else if (section === 'customers') {
        const r = await getCustomersReport(params);
        setCustomers(r?.data?.success ? r.data.data : {});
      } else if (section === 'payments') {
        const [payRes, abRes, failRes] = await Promise.all([
          getPaymentsReport(params),
          getAbandonedCartsReport(params),
          getMpesaFailureReasons().catch(() => ({ data: { success: true, data: [] } }))
        ]);
        setPayments(payRes?.data?.success ? payRes.data.data : {});
        setAbandoned(abRes?.data?.success ? abRes.data.data : {});
        setMpesaFailures(failRes?.data?.success ? (failRes.data.data || []) : []);
      } else if (section === 'inventory') {
        const r = await getInventoryReport();
        setInventory(r?.data?.success ? r.data.data : {});
      } else if (section === 'advanced') {
        if (advancedSubTab === 'funnel') {
          const funnelParams = {};
          if (timeframe === 'custom') {
            if (appliedCustom.from) funnelParams.from = appliedCustom.from;
            if (appliedCustom.to) funnelParams.to = appliedCustom.to;
          } else if (timeframe !== 'all') {
            const daysMap = { '7d': 7, '30d': 30, '90d': 90, '1y': 365 };
            const d = new Date();
            d.setDate(d.getDate() - (daysMap[timeframe] || 30));
            funnelParams.from = d.toISOString().split('T')[0];
          }
          const r = await getFunnelReport(funnelParams);
          setFunnel(r?.data?.success ? r.data.data : {});
        } else {
          const r = await getAbandonedCartsReport(params);
          setAbandoned(r?.data?.success ? r.data.data : {});
        }
      }

      fetchedCache.current.add(key);
      setLastUpdated(new Date());
    } catch (e) {
      const msg = e?.response?.data?.message || e.message || 'Unknown error';
      setError(`Failed to load ${section} report: ${msg}`);
      if (section === 'sales' && coupons === null) setCoupons({});
      if (section === 'customers' && customers === null) setCustomers({});
      if (section === 'payments' && payments === null) setPayments({});
      if (section === 'inventory' && inventory === null) setInventory({});
      if (section === 'advanced' && advancedSubTab === 'funnel' && funnel === null) setFunnel({});
      if (section === 'advanced' && advancedSubTab === 'abandoned' && abandoned === null) setAbandoned({});
    } finally {
      if (isManualRefresh) setRefreshing(false);
    }
  }, [advancedSubTab, appliedCustom.from, appliedCustom.to, buildFilterParams, filterKey, timeframe]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    loadSectionData(activeSection, false);
  }, [activeSection, advancedSubTab, filterKey, loadSectionData]);

  /* ── Load Reconciliation drawer on demand ── */
  const handleToggleReconciliation = async () => {
    if (showReconciliation) {
      setShowReconciliation(false);
      return;
    }
    setShowReconciliation(true);
    if (!reconciliation) {
      try {
        const r = await getReconciliationReport();
        setReconciliation(r?.data?.data || r?.data || {});
      } catch (e) {
        setError(e?.response?.data?.message || 'Failed to load reconciliation report.');
      }
    }
  };

  /* ── Context-aware Export CSV (every section has one) ── */
  const handleExportCSV = async () => {
    try {
      setExporting(true);
      setError(null);
      const stamp = new Date().toISOString().split('T')[0];

      if (activeSection === 'customers') {
        const r = await exportCustomersCSV();
        downloadBlob(r.data, `customers-${stamp}.csv`);
      } else if (activeSection === 'inventory') {
        const items = [...(inventory?.outOfStockItems || []), ...(inventory?.lowStockItems || [])];
        const rows = (items.length > 0 ? items : (inventory?.stockList || [])).map(p => [
          p.name, p.category || 'Uncategorized', p.stock, p.reservedStock || 0, p.status === 'out' ? 'Out of Stock' : p.status === 'low' ? 'Low Stock' : 'In Stock', p.price
        ]);
        downloadBlob(toCsv(['Product', 'Category', 'Available', 'Reserved', 'Status', 'Price (KES)'], rows), `inventory-${stamp}.csv`);
      } else if (activeSection === 'payments') {
        const rows = [
          ...(payments?.recentFailed || []).map(p => ['Failed/Expired', p.orderNumber, p.customer, p.amount, p.method, p.date ? new Date(p.date).toLocaleDateString() : '']),
          ...(payments?.recentRefunds || []).map(p => ['Refunded', p.orderNumber, p.customer, p.amount, p.method, p.date ? new Date(p.date).toLocaleDateString() : ''])
        ];
        if (rows.length > 0) {
          downloadBlob(toCsv(['Type', 'Order #', 'Customer', 'Amount (KES)', 'Method', 'Date'], rows), `payments-${stamp}.csv`);
        } else {
          const r = await exportOrdersCSV(buildFilterParams());
          downloadBlob(r.data, `payments-orders-${stamp}.csv`);
        }
      } else if (activeSection === 'advanced' && advancedSubTab === 'abandoned') {
        const rows = (abandoned?.recentAbandoned || []).map(o => [
          o.orderNumber, o.customerName, o.email, o.items, o.total, o.createdAt ? new Date(o.createdAt).toLocaleDateString() : ''
        ]);
        downloadBlob(toCsv(['Order/Draft', 'Customer', 'Contact', 'Items', 'Value (KES)', 'Date'], rows), `abandoned-carts-${stamp}.csv`);
      } else if (activeSection === 'advanced' && advancedSubTab === 'funnel') {
        const rows = (funnel?.steps || []).map(s => [
          s.event, s.totalEvents, s.uniqueSessions, `${s.stepConversionPct}%`, `${s.dropOffPct}%`, `${s.overallConversionPct}%`
        ]);
        downloadBlob(toCsv(['Step', 'Total Events', 'Unique Sessions', 'Step Conversion', 'Drop-off', 'Overall Conversion'], rows), `funnel-${stamp}.csv`);
      } else {
        // Dashboard, Sales, Statements fallback: Orders CSV
        const r = await exportOrdersCSV(buildFilterParams());
        downloadBlob(r.data, `orders-${stamp}.csv`);
      }
    } catch (e) {
      setError(e?.response?.data?.message || 'Failed to export CSV.');
    } finally {
      setExporting(false);
    }
  };

  /* ── Refresh active section ── */
  const handleRefresh = () => {
    fetchedCache.current.clear();
    if (activeSection === 'dashboard') {
      loadSalesOverview(true);
    } else if (activeSection === 'sales') {
      loadSectionData('sales', true);
    } else {
      loadSectionData(activeSection, true);
    }
  };

  /* ── Derived data ── */
  const a = salesDataPayload || {};
  const today = a.today || {};
  const attention = a.attention || {};
  const lastOrderDate = a.lastOrderDate ? new Date(a.lastOrderDate) : null;

  const salesSeries = (a.salesData || []).map(d => ({
    date: formatDateShort(d._id),
    revenue: Number(d.total || 0),
    orders: Number(d.orders || 0),
  }));
  const hasSalesSeries = salesSeries.some(d => d.revenue > 0 || d.orders > 0);

  const catData = (a.categoryDistribution || []).map(d => ({
    name: d.name,
    value: Number(d.value || 0),
    units: Number(d.units || 0),
    revenue: Number(d.revenue || 0),
  }));

  const topProductsAll = a.topProducts || [];
  const top5ByRevenue = (a.topProductsByRevenue || topProductsAll.slice(0, 5));
  const displayedSalesProducts = showAllProducts ? topProductsAll : topProductsAll.slice(0, 8);

  const needsRestocking = [
    ...(inventory?.outOfStockItems || []),
    ...(inventory?.lowStockItems || [])
  ].sort((x, y) => x.stock - y.stock);

  const exportBtnLabel = activeSection === 'customers'
    ? 'Customers CSV'
    : activeSection === 'inventory'
      ? 'Inventory CSV'
      : activeSection === 'payments'
        ? 'Payments CSV'
        : 'Export CSV';

  if (initialLoading) {
    return (
      <div className="an-loading-screen">
        <div className="an-spinner" />
        <p>Loading reports…</p>
      </div>
    );
  }

  return (
    <div className="analytics-dashboard">
      {/* ── Header: Title + Global Date Range + Export CSV + Last Updated + Refresh ── */}
      <div className="an-header">
        <div>
          <h1 className="an-title">Reports</h1>
          <p className="an-subtitle">Store performance and action items for Rerendet Coffee</p>
        </div>

        <div className="an-header-controls">
          <div className="an-timeframe-pills" role="group" aria-label="Date range">
            {TIMEFRAMES.map(tf => (
              <button
                key={tf.value}
                type="button"
                className={`an-tf-pill${timeframe === tf.value ? ' active' : ''}`}
                onClick={() => setTimeframe(tf.value)}
              >
                {tf.label}
              </button>
            ))}
          </div>

          {timeframe === 'custom' && (
            <div className="an-custom-range">
              <input
                type="date"
                className="an-date-input"
                value={customFrom}
                onChange={(e) => setCustomFrom(e.target.value)}
                aria-label="From date"
              />
              <span className="an-date-sep">to</span>
              <input
                type="date"
                className="an-date-input"
                value={customTo}
                onChange={(e) => setCustomTo(e.target.value)}
                aria-label="To date"
              />
              <button
                type="button"
                className="an-apply-btn"
                onClick={() => setAppliedCustom({ from: customFrom, to: customTo })}
              >
                Apply
              </button>
            </div>
          )}

          <div className="an-utility-group">
            <button
              type="button"
              className="an-export-btn"
              onClick={handleExportCSV}
              disabled={exporting}
            >
              <FaDownload /> {exportBtnLabel}
            </button>

            <span className="an-last-updated" title="Last refreshed">
              <FaClock />
              {lastUpdated
                ? `Updated ${lastUpdated.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                : 'Just now'}
            </span>

            <button
              type="button"
              className="an-refresh-btn"
              onClick={handleRefresh}
              disabled={refreshing}
              title="Refresh data"
              aria-label="Refresh data"
            >
              <FaSync className={refreshing ? 'an-spin' : ''} />
            </button>
          </div>
        </div>
      </div>

      {error && (
        <div className="an-error-banner">
          <FaExclamationTriangle /> <span>{error}</span>
          <button type="button" onClick={handleRefresh}>Retry</button>
        </div>
      )}

      {/* ── Navigation: 6 Main Sections + Secondary Advanced Link ── */}
      <div className="an-nav-bar">
        <div className="an-tab-nav" role="tablist">
          {MAIN_SECTIONS.map(sec => (
            <button
              key={sec.id}
              type="button"
              role="tab"
              aria-selected={activeSection === sec.id}
              className={`an-tab${activeSection === sec.id ? ' active' : ''}`}
              onClick={() => setActiveSection(sec.id)}
            >
              {sec.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          className={`an-advanced-link${activeSection === 'advanced' ? ' active' : ''}`}
          onClick={() => setActiveSection('advanced')}
        >
          <FaSlidersH /> Advanced
        </button>
      </div>

      {/* ════════════════════════════════════════════════════════════
          1. DASHBOARD (Landing)
      ════════════════════════════════════════════════════════════ */}
      {activeSection === 'dashboard' && (
        <div className="an-section">
          {/* Today Strip (vs yesterday) */}
          <div className="an-today-strip">
            <div className="an-today-item" onClick={() => navigate('/admin/orders')} role="button" tabIndex={0}>
              <span className="an-today-label">Revenue today</span>
              <div className="an-today-row">
                <strong>{fmtKes(today.revenue)}</strong>
                <TrendPill trend={today.revenueTrend} />
              </div>
              <span className="an-today-sub">vs yesterday</span>
            </div>

            <div className="an-today-item" onClick={() => navigate('/admin/orders')} role="button" tabIndex={0}>
              <span className="an-today-label">Orders today</span>
              <div className="an-today-row">
                <strong>{fmt(today.orders)}</strong>
                <TrendPill trend={today.ordersTrend} />
              </div>
              <span className="an-today-sub">vs yesterday</span>
            </div>

            <div className="an-today-item" onClick={() => navigate('/admin/transactions')} role="button" tabIndex={0}>
              <span className="an-today-label">Pending payments</span>
              <div className="an-today-row">
                <strong>{fmt(today.pendingPayments)}</strong>
                <TrendPill trend={today.pendingTrend} invert />
              </div>
              <span className="an-today-sub">vs yesterday</span>
            </div>
          </div>

          {/* 4 Period KPI Cards */}
          <div className="an-kpi-grid">
            <StatCard
              icon={<FaMoneyBillWave />}
              color="#D4AF37"
              label="Revenue"
              value={fmtKes(a.totalRevenue)}
              trend={a.revenueTrend}
              onClick={() => navigate('/admin/orders')}
            />
            <StatCard
              icon={<FaShoppingCart />}
              color="#3b82f6"
              label="Paid Orders"
              value={fmt(a.totalOrders)}
              trend={a.ordersTrend}
              onClick={() => navigate('/admin/orders')}
            />
            <StatCard
              icon={<FaCreditCard />}
              color="#10b981"
              label="Avg Order Value"
              value={fmtKes(a.averageOrderValue)}
              trend={a.aovTrend}
              onClick={() => setActiveSection('sales')}
            />
            <StatCard
              icon={<FaUsers />}
              color="#8b5cf6"
              label="Active Customers"
              value={fmt(a.activeCustomers)}
              trend={a.activeCustomersTrend}
              onClick={() => navigate('/admin/users')}
            />
          </div>

          {/* 1 Chart + Needs Attention List */}
          <div className="an-dash-split">
            <Panel
              title="Revenue & Paid Orders"
              subtitle="Daily performance for selected period"
              className="an-dash-chart"
            >
              {hasSalesSeries ? (
                <ChartBox height={290}>
                  <LineChart data={salesSeries} margin={{ top: 10, right: 20, left: 0, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--border-light)" vertical={false} />
                    <XAxis dataKey="date" tick={{ fill: 'var(--text-muted)', fontSize: 11 }} axisLine={false} tickLine={false} interval="preserveStartEnd" />
                    <YAxis yAxisId="left" tick={{ fill: 'var(--text-muted)', fontSize: 11 }} axisLine={false} tickLine={false} tickFormatter={v => `${(v / 1000).toFixed(0)}K`} />
                    <YAxis yAxisId="right" orientation="right" tick={{ fill: 'var(--text-muted)', fontSize: 11 }} axisLine={false} tickLine={false} allowDecimals={false} />
                    <Tooltip {...TTP} formatter={(v, name) => name === 'revenue' ? [fmtKes(v), 'Revenue'] : [v, 'Paid Orders']} />
                    <Legend iconType="circle" iconSize={8} formatter={n => n === 'revenue' ? 'Revenue' : 'Paid Orders'} wrapperStyle={{ fontSize: '0.78rem', paddingTop: 8 }} />
                    <Line yAxisId="left" type="monotone" dataKey="revenue" name="revenue" stroke="#D4AF37" strokeWidth={2.5} dot={false} activeDot={{ r: 5 }} />
                    <Line yAxisId="right" type="monotone" dataKey="orders" name="orders" stroke="#3b82f6" strokeWidth={2} dot={false} activeDot={{ r: 4 }} strokeDasharray="5 3" />
                  </LineChart>
                </ChartBox>
              ) : (
                <Empty
                  msg={
                    lastOrderDate
                      ? `No paid orders in this period. Last paid order: ${lastOrderDate.toLocaleDateString()}.`
                      : 'No paid orders recorded yet.'
                  }
                />
              )}
            </Panel>

            <Panel title="Needs Attention" subtitle="Items requiring action">
              <div className="an-attention-list">
                <button
                  type="button"
                  className="an-attention-row"
                  onClick={() => navigate('/admin/orders')}
                >
                  <div className="an-attention-info">
                    <strong>Orders awaiting shipment</strong>
                    <span>Paid orders not yet shipped</span>
                  </div>
                  <div className="an-attention-right">
                    <span className={`an-count-pill${(attention.awaitingShipment || 0) > 0 ? ' warn' : ''}`}>
                      {fmt(attention.awaitingShipment)}
                    </span>
                    <FaChevronRight />
                  </div>
                </button>

                <button
                  type="button"
                  className="an-attention-row"
                  onClick={() => setActiveSection('payments')}
                >
                  <div className="an-attention-info">
                    <strong>Failed or expired M-Pesa payments</strong>
                    <span>Review failed checkouts</span>
                  </div>
                  <div className="an-attention-right">
                    <span className={`an-count-pill${(attention.failedPayments || 0) > 0 ? ' danger' : ''}`}>
                      {fmt(attention.failedPayments)}
                    </span>
                    <FaChevronRight />
                  </div>
                </button>

                <button
                  type="button"
                  className="an-attention-row"
                  onClick={() => setActiveSection('inventory')}
                >
                  <div className="an-attention-info">
                    <strong>Low &amp; out-of-stock products</strong>
                    <span>Products needing restock</span>
                  </div>
                  <div className="an-attention-right">
                    <span className={`an-count-pill${(attention.lowAndOutStock || 0) > 0 ? ' warn' : ''}`}>
                      {fmt(attention.lowAndOutStock)}
                    </span>
                    <FaChevronRight />
                  </div>
                </button>

                <button
                  type="button"
                  className="an-attention-row"
                  onClick={() => { setActiveSection('advanced'); setAdvancedSubTab('abandoned'); }}
                >
                  <div className="an-attention-info">
                    <strong>Open abandoned carts</strong>
                    <span>{fmtKes(attention.abandonedCarts?.value)} potential revenue</span>
                  </div>
                  <div className="an-attention-right">
                    <span className={`an-count-pill${(attention.abandonedCarts?.count || 0) > 0 ? ' neutral' : ''}`}>
                      {fmt(attention.abandonedCarts?.count)}
                    </span>
                    <FaChevronRight />
                  </div>
                </button>
              </div>
            </Panel>
          </div>

          {/* Top 5 Products by Revenue */}
          <Panel
            title="Top 5 Products by Revenue"
            action={
              <button type="button" className="an-link-btn" onClick={() => setActiveSection('sales')}>
                View all sales <FaChevronRight />
              </button>
            }
          >
            {top5ByRevenue.length > 0 ? (
              <div className="an-table-wrap">
                <table className="an-table">
                  <thead>
                    <tr><th>#</th><th>Product</th><th>Units Sold</th><th>Revenue</th></tr>
                  </thead>
                  <tbody>
                    {top5ByRevenue.map((p, i) => (
                      <tr key={i} className="an-row-link" onClick={() => navigate('/admin/products')}>
                        <td>{i + 1}</td>
                        <td><strong>{p.name}</strong></td>
                        <td>{fmt(p.sales)}</td>
                        <td><strong>{fmtKes(p.revenue)}</strong></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty msg="No product sales in this period." />
            )}
          </Panel>
        </div>
      )}

      {/* ════════════════════════════════════════════════════════════
          2. SALES
      ════════════════════════════════════════════════════════════ */}
      {activeSection === 'sales' && (
        <div className="an-section">
          <div className="an-kpi-grid">
            <StatCard icon={<FaMoneyBillWave />} color="#D4AF37" label="Revenue" value={fmtKes(a.totalRevenue)} trend={a.revenueTrend} onClick={() => navigate('/admin/orders')} />
            <StatCard icon={<FaShoppingCart />} color="#3b82f6" label="Paid Orders" value={fmt(a.totalOrders)} trend={a.ordersTrend} onClick={() => navigate('/admin/orders')} />
            <StatCard icon={<FaCreditCard />} color="#10b981" label="Avg Order Value" value={fmtKes(a.averageOrderValue)} trend={a.aovTrend} />
            <StatCard icon={<FaBox />} color="#8b5cf6" label="Products Sold" value={fmt(a.productsSold)} trend={a.productsTrend} sub="units" onClick={() => navigate('/admin/products')} />
          </div>

          <Panel title="Revenue Trend" subtitle="Daily paid revenue">
            {hasSalesSeries ? (
              <ChartBox height={280}>
                <LineChart data={salesSeries} margin={{ top: 10, right: 20, left: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="var(--border-light)" vertical={false} />
                  <XAxis dataKey="date" tick={{ fill: 'var(--text-muted)', fontSize: 11 }} axisLine={false} tickLine={false} interval="preserveStartEnd" />
                  <YAxis tick={{ fill: 'var(--text-muted)', fontSize: 11 }} axisLine={false} tickLine={false} tickFormatter={v => `${(v / 1000).toFixed(0)}K`} />
                  <Tooltip {...TTP} formatter={(v) => [fmtKes(v), 'Revenue']} />
                  <Line type="monotone" dataKey="revenue" stroke="#D4AF37" strokeWidth={2.5} dot={false} activeDot={{ r: 5 }} />
                </LineChart>
              </ChartBox>
            ) : (
              <Empty msg="No revenue data for this period." />
            )}
          </Panel>

          <Panel
            title="Top Products"
            subtitle="Ranked by revenue"
            action={
              topProductsAll.length > 8 && (
                <button
                  type="button"
                  className="an-link-btn"
                  onClick={() => setShowAllProducts(v => !v)}
                >
                  {showAllProducts ? 'Show top 8' : `View all (${topProductsAll.length})`}
                </button>
              )
            }
          >
            {displayedSalesProducts.length > 0 ? (
              <div className="an-table-wrap">
                <table className="an-table">
                  <thead>
                    <tr><th>Rank</th><th>Product</th><th>Units</th><th>Revenue</th></tr>
                  </thead>
                  <tbody>
                    {displayedSalesProducts.map((p, i) => (
                      <tr key={i} className="an-row-link" onClick={() => navigate('/admin/products')}>
                        <td>{i + 1}</td>
                        <td><strong>{p.name}</strong></td>
                        <td>{fmt(p.sales)}</td>
                        <td><strong>{fmtKes(p.revenue)}</strong></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <Empty msg="No product sales in this period." />
            )}
          </Panel>

          <div className="an-two-col">
            <Panel title="Category Split" subtitle="Share of units sold">
              {catData.length > 0 ? (
                <ChartBox height={250}>
                  <BarChart data={catData} margin={{ top: 10, right: 16, left: -10, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--border-light)" vertical={false} />
                    <XAxis dataKey="name" tick={{ fill: 'var(--text-muted)', fontSize: 11 }} axisLine={false} tickLine={false} />
                    <YAxis tick={{ fill: 'var(--text-muted)', fontSize: 11 }} axisLine={false} tickLine={false} tickFormatter={v => `${v}%`} />
                    <Tooltip {...TTP} formatter={(v, _n, item) => [`${v}% (${fmt(item?.payload?.units)} units)`, 'Share']} />
                    <Bar dataKey="value" radius={[6, 6, 0, 0]}>
                      {catData.map((_, i) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}
                    </Bar>
                  </BarChart>
                </ChartBox>
              ) : (
                <Empty msg="No category data for this period." />
              )}
            </Panel>

            <Panel title="Coupons" subtitle="Promo code performance">
              {coupons === null ? (
                <TabLoader />
              ) : (
                <div className="an-compact-panel">
                  <div className="an-mini-kpis">
                    <div className="an-mini-kpi">
                      <span>Uses</span>
                      <strong>{fmt(coupons.summary?.totalCouponsUsed)}</strong>
                    </div>
                    <div className="an-mini-kpi">
                      <span>Discount Given</span>
                      <strong className="an-neg">{fmtKes(coupons.summary?.totalDiscountGiven)}</strong>
                    </div>
                    <div className="an-mini-kpi">
                      <span>Revenue</span>
                      <strong>{fmtKes(coupons.summary?.totalCouponRevenue)}</strong>
                    </div>
                  </div>
                  {coupons.coupons?.length > 0 ? (
                    <div className="an-table-wrap">
                      <table className="an-table">
                        <thead>
                          <tr><th>Code</th><th>Uses</th><th>Discount</th><th>Revenue</th></tr>
                        </thead>
                        <tbody>
                          {coupons.coupons.slice(0, 5).map((c, i) => (
                            <tr key={i}>
                              <td><code className="an-code">{c.code}</code></td>
                              <td>{fmt(c.uses)}</td>
                              <td className="an-neg">-{fmtKes(c.totalDiscount)}</td>
                              <td><strong>{fmtKes(c.totalRevenue)}</strong></td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <Empty msg="No coupons used in this period." />
                  )}
                </div>
              )}
            </Panel>
          </div>
        </div>
      )}

      {/* ════════════════════════════════════════════════════════════
          3. CUSTOMERS
      ════════════════════════════════════════════════════════════ */}
      {activeSection === 'customers' && (
        <div className="an-section">
          {customers === null ? <TabLoader /> : (
            <>
              <div className="an-kpi-grid an-kpi-grid--5">
                <StatCard icon={<FaUsers />} color="#8b5cf6" label="Total Buyers" value={fmt(customers.summary?.total)} trend={customers.summary?.trends?.total} onClick={() => navigate('/admin/users')} />
                <StatCard icon={<FaUserPlus />} color="#3b82f6" label="New Buyers" value={fmt(customers.summary?.new)} trend={customers.summary?.trends?.new} sub={fmtPct(customers.summary?.newRate)} onClick={() => navigate('/admin/users')} />
                <StatCard icon={<FaUserCheck />} color="#10b981" label="Returning" value={fmt(customers.summary?.returning)} trend={customers.summary?.trends?.returning} sub={fmtPct(customers.summary?.returningRate)} onClick={() => navigate('/admin/users')} />
                <StatCard icon={<FaCheckCircle />} color="#06b6d4" label="Retention Rate" value={fmtPct(customers.summary?.retentionRate ?? customers.summary?.returningRate)} trend={customers.summary?.trends?.retentionRate} />
                <StatCard icon={<FaMoneyBillWave />} color="#D4AF37" label="CLV" value={fmtKes(customers.summary?.clv)} trend={customers.summary?.trends?.clv} />
              </div>

              <Panel title="New vs Returning Buyers" subtitle="Share of first-time vs repeat customers">
                {(customers.summary?.new || 0) + (customers.summary?.returning || 0) > 0 ? (
                  <ChartBox height={260}>
                    <PieChart>
                      <Pie
                        data={[
                          { name: 'New', value: customers.summary?.new || 0 },
                          { name: 'Returning', value: customers.summary?.returning || 0 },
                        ]}
                        cx="50%" cy="46%" innerRadius={64} outerRadius={92} paddingAngle={3} dataKey="value"
                      >
                        <Cell fill="#3b82f6" />
                        <Cell fill="#10b981" />
                      </Pie>
                      <Tooltip {...TTP} />
                      <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: '0.78rem', paddingTop: 8 }} />
                    </PieChart>
                  </ChartBox>
                ) : (
                  <Empty msg="No buyer activity in this period." />
                )}
              </Panel>

              <Panel
                title="Top Returning Customers"
                subtitle="Repeat buyers ranked by order count"
                action={
                  <button type="button" className="an-export-btn" onClick={handleExportCSV} disabled={exporting}>
                    <FaDownload /> Customers CSV
                  </button>
                }
              >
                {customers.topReturning?.length > 0 ? (
                  <div className="an-table-wrap">
                    <table className="an-table">
                      <thead>
                        <tr><th>Name</th><th>Email</th><th>Orders</th><th>Total Spent</th></tr>
                      </thead>
                      <tbody>
                        {customers.topReturning.map((c, i) => (
                          <tr key={i} className="an-row-link" onClick={() => navigate('/admin/users')}>
                            <td><strong>{c.name}</strong></td>
                            <td className="an-muted">{c.email}</td>
                            <td>{fmt(c.orders)}</td>
                            <td><strong>{fmtKes(c.spent)}</strong></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <Empty msg="No returning customers in this period." />
                )}
              </Panel>
            </>
          )}
        </div>
      )}

      {/* ════════════════════════════════════════════════════════════
          4. PAYMENTS
      ════════════════════════════════════════════════════════════ */}
      {activeSection === 'payments' && (
        <div className="an-section">
          {payments === null ? <TabLoader /> : (
            <>
              <div className="an-kpi-grid">
                <StatCard icon={<FaCheckCircle />} color="#10b981" label="Successful" value={fmt(payments.summary?.paid)} trend={payments.summary?.trends?.paid} sub={fmtKes(payments.summary?.totalRevenue)} onClick={() => navigate('/admin/transactions')} />
                <StatCard icon={<FaTimesCircle />} color="#ef4444" label="Failed / Expired" value={fmt(payments.summary?.failed)} trend={payments.summary?.trends?.failed} invertTrend sub={`${fmtPct(payments.summary?.failureRate)} rate`} onClick={() => navigate('/admin/transactions')} />
                <StatCard icon={<FaUndo />} color="#f59e0b" label="Refunded" value={fmt(payments.summary?.refunded)} trend={payments.summary?.trends?.refunded} invertTrend sub={fmtKes(payments.summary?.refundedAmount)} onClick={() => navigate('/admin/transactions')} />
                <StatCard icon={<FaShoppingCart />} color="#6b7280" label="Pending" value={fmt(payments.summary?.pending)} trend={payments.summary?.trends?.pending} invertTrend onClick={() => navigate('/admin/transactions')} />
              </div>

              <div className="an-two-col">
                <Panel title="Revenue by Method" subtitle="M-Pesa STK, Paybill, Card, COD">
                  {payments.paymentMethods?.length > 0 ? (
                    <ChartBox height={260}>
                      <PieChart>
                        <Pie data={payments.paymentMethods} cx="50%" cy="46%" innerRadius={62} outerRadius={90} paddingAngle={3} dataKey="revenue" nameKey="name">
                          {payments.paymentMethods.map((_, i) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}
                        </Pie>
                        <Tooltip {...TTP} formatter={v => [fmtKes(v), 'Revenue']} />
                        <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: '0.78rem', paddingTop: 8 }} />
                      </PieChart>
                    </ChartBox>
                  ) : (
                    <Empty msg="No paid transactions in this period." />
                  )}
                </Panel>

                <Panel title="Monthly Payment Trend" subtitle="Paid vs Failed vs Refunded">
                  {payments.monthlyTrend?.length > 0 ? (
                    <ChartBox height={260}>
                      <BarChart data={payments.monthlyTrend} margin={{ top: 10, right: 12, left: -15, bottom: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="var(--border-light)" vertical={false} />
                        <XAxis dataKey="month" tick={{ fill: 'var(--text-muted)', fontSize: 11 }} axisLine={false} tickLine={false} />
                        <YAxis tick={{ fill: 'var(--text-muted)', fontSize: 11 }} axisLine={false} tickLine={false} allowDecimals={false} />
                        <Tooltip {...TTP} />
                        <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: '0.78rem' }} />
                        <Bar dataKey="paid" name="Paid" fill="#10b981" radius={[4, 4, 0, 0]} />
                        <Bar dataKey="failed" name="Failed" fill="#ef4444" radius={[4, 4, 0, 0]} />
                        <Bar dataKey="refunded" name="Refunded" fill="#f59e0b" radius={[4, 4, 0, 0]} />
                      </BarChart>
                    </ChartBox>
                  ) : (
                    <Empty msg="No monthly payment trend data." />
                  )}
                </Panel>
              </div>

              <div className="an-two-col">
                <Panel title="M-Pesa Failure Reasons" subtitle="This week vs last week">
                  {mpesaFailures?.length > 0 ? (
                    <div className="an-table-wrap">
                      <table className="an-table">
                        <thead>
                          <tr><th>Reason</th><th>This Week</th><th>Last Week</th><th>Change</th></tr>
                        </thead>
                        <tbody>
                          {mpesaFailures.map((f, i) => (
                            <tr key={i}>
                              <td>{f.reason}</td>
                              <td><strong>{fmt(f.thisWeek)}</strong></td>
                              <td className="an-muted">{fmt(f.lastWeek)}</td>
                              <td className={f.delta > 0 ? 'an-neg' : f.delta < 0 ? 'an-pos' : 'an-muted'}>
                                {f.delta > 0 ? `+${f.delta}` : f.delta}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <Empty msg="No M-Pesa failure reasons recorded this week." />
                  )}
                </Panel>

                <Panel
                  title="Abandoned Carts"
                  subtitle="Checkout drop-off summary"
                  action={
                    <button
                      type="button"
                      className="an-link-btn"
                      onClick={handleToggleReconciliation}
                    >
                      <FaBalanceScale /> Reconciliation
                    </button>
                  }
                >
                  <div className="an-mini-kpis">
                    <div className="an-mini-kpi">
                      <span>Abandoned</span>
                      <strong>{fmt(abandoned?.abandonedCount)}</strong>
                    </div>
                    <div className="an-mini-kpi">
                      <span>Lost Revenue</span>
                      <strong className="an-warn">{fmtKes(abandoned?.abandonedRevenue)}</strong>
                    </div>
                    <div className="an-mini-kpi">
                      <span>Completion Rate</span>
                      <strong className="an-pos">{fmtPct(abandoned?.checkoutCompletionRate)}</strong>
                    </div>
                  </div>
                  <div style={{ marginTop: '0.9rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                    <span className="an-muted" style={{ fontSize: '0.82rem' }}>
                      Abandonment rate: {fmtPct(abandoned?.cartAbandonmentRate)}
                    </span>
                    <button
                      type="button"
                      className="an-link-btn"
                      onClick={() => { setActiveSection('advanced'); setAdvancedSubTab('abandoned'); }}
                    >
                      Inspect abandoned carts <FaChevronRight />
                    </button>
                  </div>
                </Panel>
              </div>

              {showReconciliation && (
                <Panel
                  title="Payment Reconciliation Report"
                  subtitle="Gateway transactions vs order ledger"
                  action={
                    <button type="button" className="an-link-btn" onClick={() => setShowReconciliation(false)}>
                      Close
                    </button>
                  }
                >
                  {reconciliation ? (
                    <div className="an-mini-kpis">
                      <div className="an-mini-kpi">
                        <span>Matched</span>
                        <strong className="an-pos">{fmt(reconciliation.matchedCount ?? reconciliation.summary?.matched ?? 0)}</strong>
                      </div>
                      <div className="an-mini-kpi">
                        <span>Unmatched / Discrepancies</span>
                        <strong className="an-neg">{fmt(reconciliation.discrepancyCount ?? reconciliation.summary?.discrepancies ?? 0)}</strong>
                      </div>
                      <div className="an-mini-kpi">
                        <span>Reconciled Volume</span>
                        <strong>{fmtKes(reconciliation.totalReconciled ?? reconciliation.summary?.totalVolume ?? payments.summary?.totalRevenue)}</strong>
                      </div>
                    </div>
                  ) : (
                    <TabLoader />
                  )}
                </Panel>
              )}

              <div className="an-two-col">
                <Panel title="Recent Failed / Expired Payments">
                  {payments.recentFailed?.length > 0 ? (
                    <div className="an-table-wrap">
                      <table className="an-table">
                        <thead>
                          <tr><th>Order</th><th>Customer</th><th>Amount</th><th>Method</th><th>Date</th></tr>
                        </thead>
                        <tbody>
                          {payments.recentFailed.map((r, i) => (
                            <tr key={i} className="an-row-link" onClick={() => navigate('/admin/orders')}>
                              <td><code className="an-code">#{r.orderNumber}</code></td>
                              <td>{r.customer}</td>
                              <td className="an-neg">{fmtKes(r.amount)}</td>
                              <td className="an-muted">{r.method}</td>
                              <td className="an-muted">{r.date ? new Date(r.date).toLocaleDateString() : '—'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <Empty msg="No failed or expired payments in this period." />
                  )}
                </Panel>

                <Panel title="Recent Refunds">
                  {payments.recentRefunds?.length > 0 ? (
                    <div className="an-table-wrap">
                      <table className="an-table">
                        <thead>
                          <tr><th>Order</th><th>Customer</th><th>Amount</th><th>Method</th><th>Date</th></tr>
                        </thead>
                        <tbody>
                          {payments.recentRefunds.map((r, i) => (
                            <tr key={i} className="an-row-link" onClick={() => navigate('/admin/orders')}>
                              <td><code className="an-code">#{r.orderNumber}</code></td>
                              <td>{r.customer}</td>
                              <td className="an-neg">-{fmtKes(r.amount)}</td>
                              <td className="an-muted">{r.method}</td>
                              <td className="an-muted">{r.date ? new Date(r.date).toLocaleDateString() : '—'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <Empty msg="No refunds in this period." />
                  )}
                </Panel>
              </div>
            </>
          )}
        </div>
      )}

      {/* ════════════════════════════════════════════════════════════
          5. INVENTORY
      ════════════════════════════════════════════════════════════ */}
      {activeSection === 'inventory' && (
        <div className="an-section">
          {inventory === null ? <TabLoader /> : (
            <>
              <div className="an-kpi-grid an-kpi-grid--5">
                <StatCard icon={<FaBox />} color="#3b82f6" label="Total Products" value={fmt(inventory.summary?.total)} onClick={() => navigate('/admin/products')} />
                <StatCard icon={<FaCheckCircle />} color="#10b981" label="In Stock" value={fmt(inventory.summary?.inStock)} onClick={() => navigate('/admin/products')} />
                <StatCard icon={<FaExclamationTriangle />} color="#f59e0b" label="Low Stock" value={fmt(inventory.summary?.lowStock)} onClick={() => navigate('/admin/products?tab=inventory')} />
                <StatCard icon={<FaTimesCircle />} color="#ef4444" label="Out of Stock" value={fmt(inventory.summary?.outOfStock)} onClick={() => navigate('/admin/products?tab=inventory')} />
                <StatCard icon={<FaMoneyBillWave />} color="#D4AF37" label="Inventory Value" value={fmtKes(inventory.summary?.totalInventoryValue)} />
              </div>

              <Panel
                title="Needs Restocking"
                subtitle="Sorted by urgency (out of stock first, then lowest available)"
              >
                {needsRestocking.length > 0 ? (
                  <div className="an-table-wrap">
                    <table className="an-table">
                      <thead>
                        <tr><th>Product</th><th>Category</th><th>Available</th><th>Reserved</th><th>Status</th></tr>
                      </thead>
                      <tbody>
                        {needsRestocking.map((p, i) => (
                          <tr key={p.id || i} className="an-row-link" onClick={() => navigate('/admin/products')}>
                            <td><strong>{p.name}</strong></td>
                            <td className="an-muted">{p.category || 'Uncategorized'}</td>
                            <td><strong>{fmt(p.stock)}</strong></td>
                            <td className="an-muted">{fmt(p.reservedStock)}</td>
                            <td>
                              <span className={`an-status-badge ${p.status === 'out' ? 'out' : 'low'}`}>
                                {p.status === 'out' ? 'Out of Stock' : 'Low Stock'}
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <Empty msg="All products are sufficiently stocked." />
                )}
              </Panel>
            </>
          )}
        </div>
      )}

      {/* ════════════════════════════════════════════════════════════
          6. STATEMENTS (Unchanged ReportsManagement.jsx)
      ════════════════════════════════════════════════════════════ */}
      {activeSection === 'statements' && (
        <div className="an-section">
          <ReportsManagement />
        </div>
      )}

      {/* ════════════════════════════════════════════════════════════
          ADVANCED (Secondary: Funnel & Abandoned)
      ════════════════════════════════════════════════════════════ */}
      {activeSection === 'advanced' && (
        <div className="an-section">
          <div className="an-subtabs">
            <button
              type="button"
              className={`an-subtab${advancedSubTab === 'funnel' ? ' active' : ''}`}
              onClick={() => setAdvancedSubTab('funnel')}
            >
              Checkout Funnel
            </button>
            <button
              type="button"
              className={`an-subtab${advancedSubTab === 'abandoned' ? ' active' : ''}`}
              onClick={() => setAdvancedSubTab('abandoned')}
            >
              Abandoned Carts
            </button>
          </div>

          {advancedSubTab === 'funnel' && (
            funnel === null ? <TabLoader /> : (
              <>
                <div className="an-kpi-grid">
                  <StatCard icon={<FaBox />} color="#3b82f6" label="Product Views" value={fmt(funnel.uniqueSessions?.product_viewed)} sub={`${fmt(funnel.totals?.product_viewed)} events`} />
                  <StatCard icon={<FaShoppingCart />} color="#f59e0b" label="Checkouts Started" value={fmt(funnel.uniqueSessions?.checkout_started)} sub={`${fmt(funnel.uniqueSessions?.details_completed)} details`} />
                  <StatCard icon={<FaCreditCard />} color="#8b5cf6" label="STK Prompts" value={fmt(funnel.uniqueSessions?.payment_requested)} sub={`${fmt(funnel.uniqueSessions?.payment_failed)} failed`} />
                  <StatCard icon={<FaCheckCircle />} color="#10b981" label="Paid Conversions" value={fmt(funnel.uniqueSessions?.payment_succeeded)} sub={fmtPct(funnel.steps?.find(s => s.event === 'payment_succeeded')?.overallConversionPct || 0)} />
                </div>

                <Panel title="Checkout Conversion Funnel" subtitle="Step-to-step progression and drop-off">
                  {funnel.steps?.length > 0 ? (
                    <div className="an-table-wrap">
                      <table className="an-table">
                        <thead>
                          <tr>
                            <th>Step</th>
                            <th>Events</th>
                            <th>Sessions</th>
                            <th>Step Conv.</th>
                            <th>Drop-off</th>
                            <th>Overall</th>
                          </tr>
                        </thead>
                        <tbody>
                          {funnel.steps.map((s) => (
                            <tr key={s.event}>
                              <td><code className="an-code">{s.event}</code></td>
                              <td>{fmt(s.totalEvents)}</td>
                              <td><strong>{fmt(s.uniqueSessions)}</strong></td>
                              <td className="an-pos">{fmtPct(s.stepConversionPct)}</td>
                              <td className={s.dropOffPct > 50 ? 'an-neg' : 'an-warn'}>{fmtPct(s.dropOffPct)}</td>
                              <td>{fmtPct(s.overallConversionPct)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <Empty msg="No funnel events recorded for this period." />
                  )}
                </Panel>

                <Panel title="Daily Funnel Counts" subtitle="Event volume per day">
                  {funnel.daily?.length > 0 ? (
                    <div className="an-table-wrap">
                      <table className="an-table">
                        <thead>
                          <tr>
                            <th>Date</th>
                            <th>Views</th>
                            <th>Cart</th>
                            <th>Checkout</th>
                            <th>Details</th>
                            <th>STK</th>
                            <th>Paid</th>
                            <th>Failed</th>
                          </tr>
                        </thead>
                        <tbody>
                          {funnel.daily.map((d) => (
                            <tr key={d.date}>
                              <td><strong>{d.date}</strong></td>
                              <td>{fmt(d.product_viewed)}</td>
                              <td>{fmt(d.cart_viewed)}</td>
                              <td>{fmt(d.checkout_started)}</td>
                              <td>{fmt(d.details_completed)}</td>
                              <td>{fmt(d.payment_requested)}</td>
                              <td className="an-pos">{fmt(d.payment_succeeded)}</td>
                              <td className="an-neg">{fmt(d.payment_failed)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <Empty msg="No daily funnel activity yet." />
                  )}
                </Panel>
              </>
            )
          )}

          {advancedSubTab === 'abandoned' && (
            abandoned === null ? <TabLoader /> : (
              <>
                <div className="an-kpi-grid">
                  <StatCard icon={<FaShoppingCart />} color="#ef4444" label="Abandoned Carts" value={fmt(abandoned.abandonedCount)} />
                  <StatCard icon={<FaMoneyBillWave />} color="#f59e0b" label="Lost Revenue" value={fmtKes(abandoned.abandonedRevenue)} />
                  <StatCard icon={<FaTimesCircle />} color="#8b5cf6" label="Abandonment Rate" value={fmtPct(abandoned.cartAbandonmentRate)} />
                  <StatCard icon={<FaCheckCircle />} color="#10b981" label="Completion Rate" value={fmtPct(abandoned.checkoutCompletionRate)} />
                </div>

                <Panel title="Daily Abandoned Carts" subtitle="Unpaid open orders & drafts">
                  {abandoned.dailyAbandoned?.length > 0 ? (
                    <ChartBox height={260}>
                      <BarChart data={abandoned.dailyAbandoned} margin={{ top: 10, right: 12, left: -15, bottom: 0 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke="var(--border-light)" vertical={false} />
                        <XAxis dataKey="date" tick={{ fill: 'var(--text-muted)', fontSize: 11 }} axisLine={false} tickLine={false} interval="preserveStartEnd" />
                        <YAxis tick={{ fill: 'var(--text-muted)', fontSize: 11 }} axisLine={false} tickLine={false} allowDecimals={false} />
                        <Tooltip {...TTP} formatter={v => [v, 'Abandoned']} />
                        <Bar dataKey="count" fill="#ef4444" radius={[5, 5, 0, 0]} />
                      </BarChart>
                    </ChartBox>
                  ) : (
                    <Empty msg="No abandoned cart data in this period." />
                  )}
                </Panel>

                <Panel title="Recent Abandoned Orders & Drafts">
                  {abandoned.recentAbandoned?.length > 0 ? (
                    <div className="an-table-wrap">
                      <table className="an-table">
                        <thead>
                          <tr><th>Order</th><th>Customer</th><th>Items</th><th>Value</th><th>Date</th></tr>
                        </thead>
                        <tbody>
                          {abandoned.recentAbandoned.map((o, i) => (
                            <tr key={i} className="an-row-link" onClick={() => navigate('/admin/orders')}>
                              <td><code className="an-code">#{o.orderNumber}</code></td>
                              <td>
                                <strong>{o.customerName}</strong>
                                <div className="an-muted">{o.email}</div>
                              </td>
                              <td>{fmt(o.items)}</td>
                              <td className="an-warn"><strong>{fmtKes(o.total)}</strong></td>
                              <td className="an-muted">{o.createdAt ? new Date(o.createdAt).toLocaleDateString() : '—'}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <Empty msg="No abandoned orders found." />
                  )}
                </Panel>
              </>
            )
          )}
        </div>
      )}
    </div>
  );
};

export default Analytics;
