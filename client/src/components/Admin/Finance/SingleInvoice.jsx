// client/src/components/Admin/Finance/SingleInvoice.jsx — Renders both Rerendet & Custom Business Invoices
import React, { useState, useEffect, useContext } from 'react';
import { useParams, useNavigate, useLocation } from 'react-router-dom';
import { AppContext } from '../../../context/AppContext';
import { getInvoiceById, updateInvoiceStatus, deleteInvoice } from '../../../api/api';
import {
  ArrowLeft,
  Printer,
  Download,
  Trash2,
  CheckCircle2,
  AlertTriangle
} from 'lucide-react';
import '../../Checkout/OrderReceipt.css';
import './CreateInvoice.css';
import './SingleInvoice.css';

const SingleInvoice = () => {
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const { showAlert, publicSettings } = useContext(AppContext);

  const [invoice, setInvoice] = useState(null);
  const [loading, setLoading] = useState(true);
  const [updating, setUpdating] = useState(false);

  const fetchInvoice = async () => {
    try {
      setLoading(true);
      const res = await getInvoiceById(id);
      if (res.data?.success) {
        setInvoice(res.data.data);
      }
    } catch (err) {
      console.error('Failed to load invoice:', err);
      showAlert('Unable to load invoice details', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchInvoice();
  }, [id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!loading && invoice && location.search.includes('print=true')) {
      setTimeout(() => window.print(), 400);
    }
  }, [loading, invoice, location.search]);

  const handleMarkPaid = async () => {
    try {
      setUpdating(true);
      const res = await updateInvoiceStatus(id, { status: 'paid' });
      if (res.data?.success) {
        showAlert('Invoice marked as paid!', 'success');
        setInvoice((prev) => ({ ...prev, status: 'paid', paidAt: new Date() }));
      }
    } catch (err) {
      showAlert('Failed to update invoice status', 'error');
    } finally {
      setUpdating(false);
    }
  };

  const handleDelete = async () => {
    if (!window.confirm(`Are you sure you want to permanently delete invoice ${invoice?.invoiceNumber || ''}?`)) return;
    try {
      const res = await deleteInvoice(id);
      if (res.data?.success) {
        showAlert('Invoice deleted successfully', 'success');
        navigate('/admin/invoices');
      }
    } catch (err) {
      showAlert('Failed to delete invoice', 'error');
    }
  };

  if (loading) {
    return (
      <div className="si-loading">
        <div className="si-spinner" />
        <p>Loading invoice document…</p>
      </div>
    );
  }

  if (!invoice) {
    return (
      <div className="si-not-found">
        <AlertTriangle size={32} />
        <h3>Invoice Not Found</h3>
        <p>The requested invoice could not be located in the database.</p>
        <button onClick={() => navigate('/admin/invoices')}>Return to Invoices</button>
      </div>
    );
  }

  const client = invoice.client || {};
  const items = invoice.items || [];
  const subtotal = invoice.subtotal || 0;
  const taxAmount = invoice.taxAmount || 0;
  const shippingCost = invoice.shippingCost || 0;
  const discount = invoice.discount || 0;
  const total = invoice.total || 0;
  const currency = invoice.currency || 'KES';
  const isPaid = invoice.status === 'paid';
  const store = publicSettings?.store || {};
  const payment = publicSettings?.payment || {};

  const isCustomIssuer = invoice.issuer?.mode === 'custom';
  const issuer = isCustomIssuer
    ? {
        name: invoice.issuer?.name || 'Business Invoice',
        address: invoice.issuer?.address || invoice.issuer?.tagline || '',
        email: invoice.issuer?.email || '',
        phone: invoice.issuer?.phone || '',
        kraPin: invoice.issuer?.kraPin || '',
        logo: invoice.issuer?.logo || ''
      }
    : {
        name: invoice.issuer?.name || store.name || 'Rerendet Coffee',
        address: invoice.issuer?.address || store.address || 'Bomet, Kenya',
        email: invoice.issuer?.email || store.email || 'info@rerendetcoffee.com',
        phone: invoice.issuer?.phone || store.phone || '',
        kraPin: invoice.issuer?.kraPin || '',
        logo: invoice.issuer?.logo || store.logo || '/rerendet-logo.png'
      };

  const payInstructions = isCustomIssuer
    ? (invoice.paymentInstructions || '')
    : (invoice.paymentInstructions || `M-Pesa Paybill ${payment.paybillNumber || '516600'} · Account ${payment.paybillAccount || '934558'} · Reference ${invoice.invoiceNumber}`);

  const fmt = (n) => (Number(n) || 0).toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  return (
    <div className="single-invoice-page">
      {/* ─── TOP ACTION BAR ─── */}
      <div className="si-topbar no-print">
        <div className="si-topbar-left">
          <button className="si-btn-back" onClick={() => navigate('/admin/invoices')}>
            <ArrowLeft size={16} />
            <span>Invoices</span>
          </button>
          <div className="si-title-group">
            <h2>{invoice.invoiceNumber}</h2>
            <span className={`si-status-tag ${invoice.status}`}>
              ● {invoice.status.toUpperCase()}
            </span>
          </div>
        </div>

        <div className="si-topbar-actions">
          {!isPaid && (
            <button className="si-btn-mark-paid" onClick={handleMarkPaid} disabled={updating}>
              <CheckCircle2 size={14} />
              <span>{updating ? 'Updating…' : 'Mark as Paid'}</span>
            </button>
          )}
          <button className="si-btn-print" onClick={() => window.print()} title="Download PDF / Print">
            <Download size={15} />
            <span>Download PDF</span>
          </button>
          <button className="si-btn-print" onClick={() => window.print()} title="Print Document">
            <Printer size={15} />
            <span>Print</span>
          </button>
          <button
            className="si-btn-print"
            onClick={handleDelete}
            title="Delete Invoice"
            style={{ color: '#ef4444', borderColor: 'rgba(239, 68, 68, 0.3)' }}
          >
            <Trash2 size={15} />
            <span>Delete</span>
          </button>
        </div>
      </div>

      {/* ─── INVOICE SHEET ─── */}
      <div className="si-sheet-container">
        <div className="or-page" style={{ minHeight: 'auto', padding: 0, background: 'transparent' }}>
          <main className="or-sheet">
            <header className="or-band">
              <div className="or-brand-wrap">
                {issuer.logo && (
                  <img
                    src={issuer.logo}
                    alt={issuer.name}
                    className="or-logo"
                    onError={(e) => {
                      if (!isCustomIssuer && e.currentTarget.src.indexOf('rerendet-logo.png') === -1) {
                        e.currentTarget.src = '/rerendet-logo.png';
                      } else {
                        e.currentTarget.style.display = 'none';
                      }
                    }}
                  />
                )}
                <div className="or-brand">
                  <h1>{issuer.name}</h1>
                  <p>
                    {issuer.address}
                    {issuer.address && (issuer.email || issuer.phone) ? <br /> : null}
                    {[issuer.email, issuer.phone].filter(Boolean).join(' · ')}
                    {issuer.kraPin ? (<><br />PIN: {issuer.kraPin}</>) : null}
                  </p>
                </div>
              </div>
              <span className={`or-paid ${isPaid ? 'is-paid' : 'is-pending'}`}>
                <i aria-hidden="true" />
                {isPaid ? 'Paid' : 'Due'}
              </span>
            </header>

            <section className="or-amount">
              <small>{isPaid ? 'Total paid' : 'Amount due'}</small>
              <strong>{currency} {fmt(total)}</strong>
              <span>Invoice issued {new Date(invoice.issueDate || invoice.createdAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}</span>
            </section>

            <dl className="or-meta">
              <div>
                <dt>Invoice no.</dt>
                <dd>{invoice.invoiceNumber}</dd>
              </div>
              <div>
                <dt>Issue date</dt>
                <dd>{new Date(invoice.issueDate || invoice.createdAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}</dd>
              </div>
              {!isPaid && (
                <div>
                  <dt>Due date</dt>
                  <dd>{new Date(invoice.dueDate || invoice.createdAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}</dd>
                </div>
              )}
            </dl>

            <section className="or-parties">
              <div>
                <h2>Billed to</h2>
                <p>
                  <b>{client.name || 'Valued Client'}</b>
                  {client.company && (<><br />{client.company}</>)}
                  {client.email && (<><br />{client.email}</>)}
                  {client.phone && (<><br />{client.phone}</>)}
                  {client.kraPin && (<><br />KRA PIN: {client.kraPin}</>)}
                </p>
              </div>
              <div>
                <h2>Address</h2>
                <p>
                  {[client.address, client.city].filter(Boolean).join(', ') || '—'}
                  <br />
                  {client.country || 'Kenya'}
                </p>
              </div>
            </section>

            <section className="or-items" aria-label="Items">
              {items.map((item, idx) => {
                const qty = Number(item.quantity) || 1;
                const unit = Number(item.unitPrice) || 0;
                const line = Number(item.total) || unit * qty;
                return (
                  <div key={idx} className="or-row">
                    <div>
                      <b>{item.name}</b>
                      {item.description && <div className="or-sub">{item.description}</div>}
                    </div>
                    <div className="or-price">{currency} {fmt(line)}</div>
                    <div className="or-sub">{currency} {fmt(unit)} each</div>
                    <div className="or-qty">Qty {qty}</div>
                  </div>
                );
              })}
            </section>

            <section className="or-totals">
              <div>
                <span className="or-k">Subtotal</span>
                <span>{currency} {fmt(subtotal)}</span>
              </div>
              {discount > 0 && (
                <div>
                  <span className="or-k">Discount</span>
                  <span>− {currency} {fmt(discount)}</span>
                </div>
              )}
              {taxAmount > 0 && (
                <div>
                  <span className="or-k">VAT{invoice.taxRate ? ` (${invoice.taxRate}%)` : ''}</span>
                  <span>{currency} {fmt(taxAmount)}</span>
                </div>
              )}
              {shippingCost > 0 && (
                <div>
                  <span className="or-k">Delivery</span>
                  <span>{currency} {fmt(shippingCost)}</span>
                </div>
              )}
              <div className="or-grand">
                <span>{isPaid ? 'Total paid' : 'Total due'}</span>
                <span>{currency} {fmt(total)}</span>
              </div>
            </section>

            {(invoice.signatureImage || (invoice.signatoryName && !/^authorized (farm )?signatory$/i.test(invoice.signatoryName.trim()))) && (
              <div className="ci-preview-sig">
                {invoice.signatureImage && <img src={invoice.signatureImage} alt="Authorized Signature" />}
                {invoice.signatoryName && <span>{invoice.signatoryName}</span>}
              </div>
            )}

            <footer className="or-foot">
              Goods once sold cannot be returned unless damaged in transit or incorrect upon delivery.
              <br />
              <br />
              {invoice.notes && !/^thank you for choosing rerendet/i.test(invoice.notes.trim()) && (
                <>
                  {invoice.notes}
                  <br />
                  <br />
                </>
              )}
              {(issuer.email || issuer.phone) && (
                <>
                  <b>Questions about this invoice?</b>
                  {[issuer.email, issuer.phone].filter(Boolean).join(' · ')}
                  <br />
                  <br />
                </>
              )}
              {isCustomIssuer
                ? 'Thank you for your business.'
                : `Thank you for choosing ${issuer.name}.`}
            </footer>
          </main>
        </div>
      </div>
    </div>
  );
};

export default SingleInvoice;
