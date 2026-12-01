// components/Checkout/OrderReceipt.jsx — Official Rerendet Coffee Payment Receipt
import React, { useEffect, useState, useContext, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { AppContext } from '../../context/AppContext';
import { getAdminWhatsAppNumber } from '../../utils/whatsappHelper';
import { resolveReceiptIdentifiers } from '../../utils/receiptHelper';
import { FaArrowLeft, FaReceipt, FaDownload } from 'react-icons/fa';
import './OrderReceipt.css';

const formatKES = (num) => {
  const n = Number(num) || 0;
  return n.toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};

const OrderReceipt = () => {
  const { id } = useParams();
  const navigate = useNavigate();
  const { token, showNotification, publicSettings } = useContext(AppContext);
  const searchParams = new URLSearchParams(window.location.search);
  const accessToken = searchParams.get('token') || '';
  const [order, setOrder] = useState(null);
  const [loading, setLoading] = useState(true);
  const printRef = useRef(null);

  useEffect(() => {
    if (!id) return;
    (async () => {
      try {
        const fetchUrl = `/api/orders/${id}${accessToken ? `?token=${encodeURIComponent(accessToken)}` : ''}`;
        const res = await fetch(fetchUrl, {
          headers: {
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...(accessToken ? { 'X-Order-Access-Token': accessToken } : {})
          }
        });
        const result = await res.json();
        if (result.success && result.data) {
          setOrder(result.data);
        } else {
          throw new Error(result.message);
        }
      } catch (err) {
        console.error(err);
        showNotification?.('Could not load receipt details', 'error');
      } finally {
        setLoading(false);
      }
    })();
  }, [id, token, accessToken, showNotification]);

  const handlePrint = () => {
    window.print();
  };

  if (loading) {
    return (
      <div className="or-page">
        <div className="or-state-card">
          <div className="or-spinner" />
          <p>Preparing official receipt…</p>
        </div>
      </div>
    );
  }

  if (!order) {
    return (
      <div className="or-page">
        <div className="or-state-card">
          <FaReceipt className="or-error-icon" />
          <h2>Receipt Not Found</h2>
          <button type="button" className="or-action-btn" onClick={() => navigate('/account?tab=orders')}>
            Go to My Orders
          </button>
        </div>
      </div>
    );
  }

  const addr = order.shippingAddress || {};
  const items = order.items || [];
  const store = publicSettings?.store || {};

  const storeName = store.name || 'Rerendet Coffee';
  const storeLogo = store.logo || '/rerendet-logo.png';
  const storeAddress = store.address || 'Bomet, Kenya';
  const storeEmail = store.email || publicSettings?.support?.email || 'info@rerendetcoffee.com';
  const storePhone = store.phone || publicSettings?.support?.phone || (publicSettings ? `+${getAdminWhatsAppNumber(publicSettings)}` : '+254 705 684 894');

  const isPaid =
    order.paymentStatus === 'paid' ||
    order.status === 'paid' ||
    (order.totalPaid > 0 && order.totalPaid >= (order.total || 1));

  // Clean Receipt No (strictly REC-...) & separate M-Pesa Transaction Ref
  const { cleanReceiptNo, transactionRef } = resolveReceiptIdentifiers(order);

  // Date & time ("23 Nov 2026, 9:55 AM")
  const dateObj = order.receipt?.issueDate || order.createdAt || new Date();
  const receiptDateTime = new Date(dateObj).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true
  });

  const customerFullName =
    order.contact?.name ||
    `${addr.firstName || ''} ${addr.lastName || ''}`.trim() ||
    order.user?.name ||
    'Customer';
  const customerEmail = order.contact?.email || addr.email || order.user?.email || '—';
  const customerPhone = order.contact?.phone || addr.phone || order.user?.phone || '—';

  const shippingTown = addr.town || addr.city || 'Bomet';
  const rawCounty = addr.county || 'Bomet';
  const shippingCounty = /county$/i.test(rawCounty.trim()) ? rawCounty.trim() : `${rawCounty.trim()} County`;
  const shippingStreet = (addr.address || '').trim();
  const deliveryLine1 = [shippingStreet, shippingTown].filter(Boolean).join(', ');
  const deliveryLine2 = `${shippingCounty}, Kenya`;

  const getPaymentMethodLabel = (method) => {
    if (!method) return 'M-Pesa';
    const m = String(method).toLowerCase();
    if (m === 'paybill') return 'M-Pesa Paybill';
    if (m === 'cod') return 'Cash on Delivery';
    if (m === 'card') return 'Card';
    return 'M-Pesa';
  };
  const paymentMethodLabel = getPaymentMethodLabel(order.paymentMethod);

  const subtotal = Number(order.subtotal || order.itemsTotal || 0);
  const shippingCost = Number(order.shippingCost ?? order.deliveryFee ?? 0);
  const discount = Number(order.discountAmount ?? order.discount ?? 0);
  const grandTotal = Number(order.totalAmount ?? order.total ?? 0);
  const orderTax = Number(order.tax || 0);

  const pdfHref = `/api/orders/${order._id || order.orderNumber}/receipt${accessToken ? `?token=${encodeURIComponent(accessToken)}` : ''}`;

  return (
    <div className="or-page">
      {/* Top Bar (hidden when printing) */}
      <div className="or-topbar no-print">
        <button type="button" className="or-back-btn" onClick={() => navigate(-1)}>
          <FaArrowLeft size={12} /> Back
        </button>
        {isPaid && (
          <a href={pdfHref} target="_blank" rel="noopener noreferrer" className="or-pdf-link">
            <FaDownload size={12} /> Official PDF
          </a>
        )}
      </div>

      {/* Official Receipt Sheet */}
      <main className="or-sheet" ref={printRef}>
        <header className="or-band">
          <div className="or-brand-wrap">
            <img
              src={storeLogo}
              alt={storeName}
              className="or-logo"
              onError={(e) => {
                if (e.currentTarget.src.indexOf('rerendet-logo.png') === -1) {
                  e.currentTarget.src = '/rerendet-logo.png';
                } else {
                  e.currentTarget.style.display = 'none';
                }
              }}
            />
            <div className="or-brand">
              <h1>{storeName}</h1>
              <p>
                {storeAddress}
                <br />
                {storeEmail} · {storePhone}
              </p>
            </div>
          </div>

          <span className={`or-paid ${isPaid ? 'is-paid' : 'is-pending'}`}>
            <i aria-hidden="true" />
            {isPaid ? 'Paid' : 'Pending'}
          </span>
        </header>

        <section className="or-amount">
          <small>{isPaid ? 'Total paid' : 'Total amount'}</small>
          <strong>KES {formatKES(grandTotal)}</strong>
          <span>
            via {paymentMethodLabel} on {receiptDateTime}
          </span>
        </section>

        <dl className="or-meta">
          <div>
            <dt>Receipt no.</dt>
            <dd>{cleanReceiptNo}</dd>
          </div>
          <div>
            <dt>Order no.</dt>
            <dd>{order.orderNumber}</dd>
          </div>
          {transactionRef && (
            <div>
              <dt>M-Pesa transaction ref.</dt>
              <dd>{transactionRef}</dd>
            </div>
          )}
          {order.trackingNumber && (
            <div>
              <dt>Tracking code</dt>
              <dd>{order.trackingNumber}</dd>
            </div>
          )}
        </dl>

        <section className="or-parties">
          <div>
            <h2>Customer</h2>
            <p>
              <b>{customerFullName}</b>
              <br />
              {customerEmail}
              <br />
              {customerPhone}
            </p>
          </div>
          <div>
            <h2>Delivery address</h2>
            <p>
              {deliveryLine1}
              <br />
              {deliveryLine2}
            </p>
          </div>
        </section>

        <section className="or-items" aria-label="Items">
          {items.map((item, idx) => {
            const itemQty = Number(item.quantity) || 1;
            const unitPrice = Number(item.price ?? item.unitPrice ?? 0);
            const lineTotal = itemQty * unitPrice;
            const itemVariant = [item.size || '250g', item.grind ? item.grind : 'Whole beans'].join(' · ');

            return (
              <div key={idx} className="or-row">
                <div>
                  <b>{item.name || 'Rerendet AA Arabica Reserve'}</b>
                  <div className="or-sub">{itemVariant}</div>
                </div>
                <div className="or-price">KES {formatKES(lineTotal)}</div>
                <div className="or-sub">KES {formatKES(unitPrice)} each</div>
                <div className="or-qty">Qty {itemQty}</div>
              </div>
            );
          })}
        </section>

        <section className="or-totals">
          <div>
            <span className="or-k">Subtotal</span>
            <span>KES {formatKES(subtotal)}</span>
          </div>

          {discount > 0 && (
            <div>
              <span className="or-k">Discount</span>
              <span>− KES {formatKES(discount)}</span>
            </div>
          )}

          {orderTax > 0 && (
            <div>
              <span className="or-k">VAT</span>
              <span>KES {formatKES(orderTax)}</span>
            </div>
          )}

          <div>
            <span className="or-k">Delivery (Highland delivery)</span>
            <span>{shippingCost > 0 ? `KES ${formatKES(shippingCost)}` : 'Free'}</span>
          </div>

          <div className="or-grand">
            <span>{isPaid ? 'Total paid' : 'Total due'}</span>
            <span>KES {formatKES(grandTotal)}</span>
          </div>
        </section>

        <footer className="or-foot">
          Goods once sold cannot be returned unless damaged in transit or incorrect upon delivery.
          <br />
          <br />
          <b>Questions about your order?</b>
          {storeEmail} · {storePhone}
          <br />
          <br />
          Thank you for shopping with {storeName}.
        </footer>
      </main>

      <div className="or-actions no-print">
        <button type="button" className="or-action-btn" onClick={handlePrint}>
          Print or save as PDF
        </button>
      </div>
    </div>
  );
};

export default OrderReceipt;
