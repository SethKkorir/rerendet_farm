// Orders & Receipts ledger: every order with its payment state and a receipt download.
import React, { useState, useEffect, useContext, useCallback } from 'react';
import { AppContext } from '../../../context/AppContext';
import { getOrderPaymentsLedger, downloadAdminOrderReceiptBlob } from '../../../api/api';
import { Search, Download, RefreshCw } from 'lucide-react';
import './OrderPaymentsLedger.css';

const STATES = [
  { id: 'all', label: 'All' },
  { id: 'paid', label: 'Paid' },
  { id: 'partial', label: 'Part-paid' },
  { id: 'pending', label: 'Awaiting payment' },
  { id: 'expired', label: 'Expired / Cancelled' },
  { id: 'refunded', label: 'Refunded' }
];

const STATUS_LABEL = {
  paid: 'Paid',
  partially_paid: 'Part-paid',
  pending: 'Awaiting payment',
  payment_reported: 'Verifying',
  expired: 'Expired',
  failed: 'Cancelled',
  refunded: 'Refunded'
};

const kes = (n) => `KES ${(Number(n) || 0).toLocaleString()}`;

const OrderPaymentsLedger = () => {
  const { showAlert } = useContext(AppContext);
  const [rows, setRows] = useState([]);
  const [metrics, setMetrics] = useState({});
  const [pagination, setPagination] = useState({ page: 1, pages: 1, total: 0 });
  const [state, setState] = useState('all');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [downloadingId, setDownloadingId] = useState(null);

  const load = useCallback(async () => {
    try {
      setLoading(true);
      const res = await getOrderPaymentsLedger({ state, search: query || undefined, page, limit: 20 });
      if (res.data?.success) {
        setRows(res.data.data.rows || []);
        setMetrics(res.data.data.metrics || {});
        setPagination(res.data.data.pagination || { page: 1, pages: 1, total: 0 });
      }
    } catch (err) {
      showAlert?.('Unable to load orders ledger', 'error');
    } finally {
      setLoading(false);
    }
  }, [state, query, page, showAlert]);

  useEffect(() => { load(); }, [load]);

  const submitSearch = (e) => {
    e.preventDefault();
    setPage(1);
    setQuery(search.trim());
  };

  const downloadReceipt = async (row) => {
    try {
      setDownloadingId(row._id);
      const res = await downloadAdminOrderReceiptBlob(row._id);
      const url = window.URL.createObjectURL(new Blob([res.data], { type: 'application/pdf' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `Rerendet-Receipt-${row.receiptNumber || row.orderNumber}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
    } catch (err) {
      showAlert?.('Receipt is not available for this order yet', 'error');
    } finally {
      setDownloadingId(null);
    }
  };

  return (
    <div className="opl">
      <div className="opl-kpis">
        <div className="opl-kpi">
          <span>Money received</span>
          <strong>{kes(metrics.collected)}</strong>
        </div>
        <div className="opl-kpi">
          <span>Fully paid orders</span>
          <strong>{metrics.paidCount || 0}</strong>
        </div>
        <div className="opl-kpi">
          <span>Part-paid orders</span>
          <strong>{metrics.partialCount || 0}</strong>
        </div>
      </div>

      <div className="opl-controls">
        <div className="opl-tabs">
          {STATES.map((s) => (
            <button
              key={s.id}
              type="button"
              className={state === s.id ? 'active' : ''}
              onClick={() => { setState(s.id); setPage(1); }}
            >
              {s.label}
            </button>
          ))}
        </div>
        <form onSubmit={submitSearch} className="opl-search">
          <Search size={14} />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Order #, name, phone, M-Pesa code, receipt"
          />
        </form>
        <button type="button" className="opl-refresh" onClick={load} title="Refresh">
          <RefreshCw size={14} className={loading ? 'opl-spin' : ''} />
        </button>
      </div>

      <div className="opl-table-wrap">
        {loading && rows.length === 0 ? (
          <p className="opl-empty">Loading orders…</p>
        ) : rows.length === 0 ? (
          <p className="opl-empty">No orders match this view.</p>
        ) : (
          <table className="opl-table">
            <thead>
              <tr>
                <th>Order</th>
                <th>Customer</th>
                <th>Method</th>
                <th className="r">Total</th>
                <th className="r">Paid</th>
                <th className="r">Balance</th>
                <th>Status</th>
                <th>M-Pesa code</th>
                <th className="r">Receipt</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r._id}>
                  <td>
                    <strong>#{r.orderNumber}</strong>
                    <small>{new Date(r.createdAt).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })}</small>
                  </td>
                  <td>
                    {r.customerName}
                    <small>{r.phone}</small>
                  </td>
                  <td className="cap">{r.method === 'paybill' ? 'Paybill' : r.method === 'cod' ? 'Cash on delivery' : 'M-Pesa STK'}</td>
                  <td className="r">{kes(r.total)}</td>
                  <td className="r">{kes(r.paid)}</td>
                  <td className="r">{r.balance > 0 ? kes(r.balance) : '—'}</td>
                  <td>
                    <span className={`opl-pill ${r.paymentStatus}`}>
                      {r.orderStatus === 'cancelled' && r.paymentStatus !== 'refunded' && r.paymentStatus !== 'paid'
                        ? 'Cancelled'
                        : STATUS_LABEL[r.paymentStatus] || r.paymentStatus}
                    </span>
                  </td>
                  <td className="mono">{r.mpesaCodes.length ? r.mpesaCodes.join(', ') : '—'}</td>
                  <td className="r">
                    {r.canDownloadReceipt ? (
                      <button
                        type="button"
                        className="opl-dl"
                        disabled={downloadingId === r._id}
                        onClick={() => downloadReceipt(r)}
                      >
                        <Download size={13} />
                        {downloadingId === r._id ? 'Preparing…' : 'Receipt'}
                      </button>
                    ) : (
                      <span className="opl-none">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {pagination.pages > 1 && (
        <div className="opl-pager">
          <button type="button" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>Previous</button>
          <span>Page {pagination.page} of {pagination.pages} · {pagination.total} orders</span>
          <button type="button" disabled={page >= pagination.pages} onClick={() => setPage((p) => p + 1)}>Next</button>
        </div>
      )}
    </div>
  );
};

export default OrderPaymentsLedger;
