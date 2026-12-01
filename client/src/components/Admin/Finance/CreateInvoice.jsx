// client/src/components/Admin/Finance/CreateInvoice.jsx — Versatile Invoice Creator (Rerendet & Custom Business)
import React, { useState, useContext, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { AppContext } from '../../../context/AppContext';
import { createInvoice } from '../../../api/api';
import {
  Plus,
  Trash2,
  Printer,
  Send,
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Upload,
  FileCheck,
  Building2,
  Coffee
} from 'lucide-react';
import '../../Checkout/OrderReceipt.css';
import './CreateInvoice.css';

const RERENDET_PRESETS = [
  { name: 'Rerendet AA Medium Roast (500g)', unitPrice: 1800 },
  { name: 'Highland Peaberry Roast (250g)', unitPrice: 1400 },
  { name: 'Bulk Roasted Beans (1kg Bag)', unitPrice: 3200 },
  { name: 'Hass Avocados (Per Crate / 15kg)', unitPrice: 2200 },
  { name: 'Raw Organic Farm Honey (1kg Jar)', unitPrice: 1500 },
  { name: 'Premium Macadamia Nuts (1kg Pack)', unitPrice: 1800 },
  { name: 'Grafted Coffee Seedlings (Batch of 50)', unitPrice: 5000 }
];

const CURRENCIES = ['KES', 'USD', 'EUR', 'GBP'];

const CreateInvoice = () => {
  const { showAlert, publicSettings } = useContext(AppContext);
  const navigate = useNavigate();
  const invoicePrintRef = useRef(null);
  const sigInputRef = useRef(null);
  const logoInputRef = useRef(null);

  const store = publicSettings?.store || {};
  const paymentCfg = publicSettings?.payment || {};
  const defaultRerendetPayInstructions = `M-Pesa Paybill ${paymentCfg.paybillNumber || '516600'} · Account ${paymentCfg.paybillAccount || '934558'}`;

  const [submitting, setSubmitting] = useState(false);
  const [showExtraClientDetails, setShowExtraClientDetails] = useState(false);

  // Issuer mode: 'rerendet' or 'custom' (any external / personal / other business)
  const [issuerMode, setIssuerMode] = useState('rerendet');
  const [customIssuer, setCustomIssuer] = useState({
    name: '',
    tagline: '',
    email: '',
    phone: '',
    address: '',
    kraPin: '',
    logo: ''
  });

  // Signature
  const [signatureImage, setSignatureImage] = useState(store.signature || '');
  const [signatoryName, setSignatoryName] = useState(store.signatoryName || 'Authorized Signatory');

  useEffect(() => {
    if (issuerMode === 'rerendet') {
      if (store.signature && !signatureImage) setSignatureImage(store.signature);
      if (store.signatoryName && signatoryName === 'Authorized Signatory') setSignatoryName(store.signatoryName);
    }
  }, [store.signature, store.signatoryName]); // eslint-disable-line react-hooks/exhaustive-deps

  // Invoice Number, Currency & Dates
  const [invoiceNumber, setInvoiceNumber] = useState(
    () => `INV-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`
  );
  const [currency, setCurrency] = useState('KES');
  const [issueDate, setIssueDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [dueDate, setDueDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 14);
    return d.toISOString().split('T')[0];
  });

  // Client Details
  const [client, setClient] = useState({
    name: '',
    phone: '',
    email: '',
    company: '',
    kraPin: '',
    address: '',
    city: 'Nairobi',
    country: 'Kenya'
  });

  // Line items
  const [items, setItems] = useState([
    { id: 1, name: '', description: '', quantity: 1, unitPrice: 0 }
  ]);

  // Financials & Payment
  const [taxRate, setTaxRate] = useState(0);
  const [shippingCost, setShippingCost] = useState(0);
  const [discount, setDiscount] = useState(0);
  const [paymentMethod, setPaymentMethod] = useState('MPESA');
  const [paymentInstructions, setPaymentInstructions] = useState(defaultRerendetPayInstructions);
  const [notes, setNotes] = useState('');

  // Switch between Rerendet and Custom Business cleanly
  const handleSwitchIssuerMode = (mode) => {
    if (mode === issuerMode) return;
    setIssuerMode(mode);
    if (mode === 'custom') {
      // Clear Rerendet-only defaults so nothing Rerendet leaks into an unrelated invoice
      if (paymentInstructions === defaultRerendetPayInstructions) {
        setPaymentInstructions('');
      }
      if (signatureImage === store.signature) {
        setSignatureImage('');
      }
      if (signatoryName === (store.signatoryName || 'Authorized Signatory')) {
        setSignatoryName('');
      }
    } else {
      if (!paymentInstructions.trim()) {
        setPaymentInstructions(defaultRerendetPayInstructions);
      }
      if (!signatureImage && store.signature) {
        setSignatureImage(store.signature);
      }
      if (!signatoryName.trim()) {
        setSignatoryName(store.signatoryName || 'Authorized Signatory');
      }
    }
  };

  // Calculations
  const subtotal = items.reduce(
    (acc, it) => acc + (Number(it.quantity) || 0) * (Number(it.unitPrice) || 0),
    0
  );
  const taxAmount = Number(taxRate) > 0 ? Math.round((subtotal * Number(taxRate)) / 100) : 0;
  const grandTotal = Math.max(
    0,
    subtotal + taxAmount + Number(shippingCost || 0) - Number(discount || 0)
  );

  const fmt = (n) =>
    (Number(n) || 0).toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  const handleAddItem = (preset = null) => {
    const newItem = preset
      ? { id: Date.now() + Math.random(), name: preset.name, description: '', quantity: 1, unitPrice: preset.unitPrice }
      : { id: Date.now() + Math.random(), name: '', description: '', quantity: 1, unitPrice: 0 };

    setItems((prev) => {
      // Replace the single blank starter row if using a quick preset
      if (preset && prev.length === 1 && !prev[0].name.trim() && Number(prev[0].unitPrice) === 0) {
        return [newItem];
      }
      return [...prev, newItem];
    });
  };

  const handleItemChange = (id, field, value) => {
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, [field]: value } : it)));
  };

  const handleRemoveItem = (id) => {
    if (items.length <= 1) {
      showAlert('At least one line item is required', 'warning');
      return;
    }
    setItems((prev) => prev.filter((it) => it.id !== id));
  };

  const readImageFile = (file, setter) => {
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      showAlert('Image must be smaller than 2MB', 'warning');
      return;
    }
    const reader = new FileReader();
    reader.onload = (ev) => setter(ev.target.result);
    reader.readAsDataURL(file);
  };

  const handleSubmit = async (e) => {
    if (e) e.preventDefault();
    if (issuerMode === 'custom' && !customIssuer.name.trim()) {
      showAlert('Please enter your Business / Issuer name', 'error');
      return;
    }
    if (!client.name.trim()) {
      showAlert('Please enter the customer / client name', 'error');
      return;
    }
    if (items.some((it) => !it.name.trim() || Number(it.unitPrice) <= 0)) {
      showAlert('Every line item needs a description and a unit price above 0', 'error');
      return;
    }

    try {
      setSubmitting(true);
      const issuerPayload = issuerMode === 'custom'
        ? { mode: 'custom', ...customIssuer }
        : {
          mode: 'rerendet',
          name: store.name || 'Rerendet Coffee',
          tagline: 'Great Rift Valley Highlands · Bomet, Kenya',
          email: store.email || 'info@rerendetcoffee.com',
          phone: store.phone || '',
          address: store.address || 'Bomet, Kenya',
          logo: store.logo || '/rerendet-logo.png'
        };

      const payload = {
        invoiceNumber: invoiceNumber.trim(),
        issuer: issuerPayload,
        client,
        items: items.map((it) => ({
          name: it.name.trim(),
          description: (it.description || '').trim(),
          quantity: Math.max(1, Number(it.quantity) || 1),
          unitPrice: Math.max(0, Number(it.unitPrice) || 0)
        })),
        taxRate: Number(taxRate) || 0,
        shippingCost: Number(shippingCost) || 0,
        discount: Number(discount) || 0,
        currency,
        issueDate,
        dueDate,
        paymentTerms: 'due_on_receipt',
        paymentMethod,
        notes: notes.trim(),
        paymentInstructions: paymentInstructions.trim(),
        signatureImage,
        signatoryName: signatoryName.trim()
      };

      const res = await createInvoice(payload);
      if (res.data?.success) {
        showAlert(`Invoice ${res.data.data.invoiceNumber} created`, 'success');
        navigate(`/admin/invoices/${res.data.data._id}`);
      }
    } catch (err) {
      console.error('Invoice creation failed:', err);
      showAlert(err.response?.data?.message || 'Failed to create invoice', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  // Resolved active issuer for live preview
  const activeIssuer = issuerMode === 'custom'
    ? {
      name: customIssuer.name.trim() || 'Your Business Name',
      address: customIssuer.address.trim() || customIssuer.tagline.trim(),
      email: customIssuer.email.trim(),
      phone: customIssuer.phone.trim(),
      kraPin: customIssuer.kraPin.trim(),
      logo: customIssuer.logo || ''
    }
    : {
      name: store.name || 'Rerendet Coffee',
      address: store.address || 'Bomet, Kenya',
      email: store.email || 'info@rerendetcoffee.com',
      phone: store.phone || '',
      kraPin: '',
      logo: store.logo || '/rerendet-logo.png'
    };

  const fmtDate = (iso) => {
    if (!iso) return '—';
    const d = new Date(iso);
    return Number.isNaN(d.getTime())
      ? iso
      : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  };

  return (
    <div className="create-invoice-page">
      {/* ─── TOP ACTION BAR ─── */}
      <div className="ci-topbar no-print">
        <div className="ci-topbar-left">
          <button className="ci-btn-back" onClick={() => navigate('/admin/invoices')} type="button">
            <ArrowLeft size={16} />
            <span>Invoices</span>
          </button>
          <div className="ci-title-group">
            <h2>Create Invoice</h2>
          </div>
        </div>

        <div className="ci-topbar-actions">
          <button className="ci-btn-secondary" onClick={() => window.print()} type="button">
            <Printer size={15} />
            <span>Print</span>
          </button>
          <button
            className="ci-btn-primary"
            onClick={handleSubmit}
            disabled={submitting}
            type="button"
          >
            <Send size={15} />
            <span>{submitting ? 'Saving…' : 'Save & Issue Invoice'}</span>
          </button>
        </div>
      </div>

      {/* ─── SPLIT LAYOUT ─── */}
      <div className="ci-split-layout">
        {/* ─── LEFT: FORM ─── */}
        <div className="ci-form-pane no-print">

          {/* 1. Issuer / From */}
          <div className="ci-card">
            <div className="ci-card-header">
              <h3>1. Issuing Business (From)</h3>
              <p className="ci-card-sub">Issue as Rerendet Coffee or for any other business, venture, or personal service.</p>
            </div>

            <div className="ci-issuer-switch" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={issuerMode === 'rerendet'}
                className={`ci-issuer-opt ${issuerMode === 'rerendet' ? 'active' : ''}`}
                onClick={() => handleSwitchIssuerMode('rerendet')}
              >
                <Coffee size={15} />
                <span>Rerendet Coffee</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={issuerMode === 'custom'}
                className={`ci-issuer-opt ${issuerMode === 'custom' ? 'active' : ''}`}
                onClick={() => handleSwitchIssuerMode('custom')}
              >
                <Building2 size={15} />
                <span>Custom / Other Business</span>
              </button>
            </div>

            {issuerMode === 'custom' && (
              <div className="ci-grid-2" style={{ marginTop: '1rem' }}>
                <div className="ci-field full-col">
                  <label>Business / Sender Name *</label>
                  <input
                    type="text"
                    value={customIssuer.name}
                    onChange={(e) => setCustomIssuer({ ...customIssuer, name: e.target.value })}
                    placeholder="e.g. Rift Valley Logistics Ltd or Your Name"
                  />
                </div>

                <div className="ci-field">
                  <label>Email</label>
                  <input
                    type="email"
                    value={customIssuer.email}
                    onChange={(e) => setCustomIssuer({ ...customIssuer, email: e.target.value })}
                    placeholder="billing@company.com"
                  />
                </div>

                <div className="ci-field">
                  <label>Phone</label>
                  <input
                    type="tel"
                    value={customIssuer.phone}
                    onChange={(e) => setCustomIssuer({ ...customIssuer, phone: e.target.value })}
                    placeholder="+254 7XX XXX XXX"
                  />
                </div>

                <div className="ci-field">
                  <label>Address / Location</label>
                  <input
                    type="text"
                    value={customIssuer.address}
                    onChange={(e) => setCustomIssuer({ ...customIssuer, address: e.target.value })}
                    placeholder="e.g. Westlands, Nairobi"
                  />
                </div>

                <div className="ci-field">
                  <label>KRA PIN / Tax ID (optional)</label>
                  <input
                    type="text"
                    value={customIssuer.kraPin}
                    onChange={(e) => setCustomIssuer({ ...customIssuer, kraPin: e.target.value.toUpperCase() })}
                    placeholder="e.g. P051234567Z"
                  />
                </div>

                <div className="ci-field full-col">
                  <label>Business Logo (optional)</label>
                  <div className="ci-sig-file-row">
                    <input
                      type="file"
                      ref={logoInputRef}
                      accept="image/*"
                      onChange={(e) => readImageFile(e.target.files?.[0], (url) => setCustomIssuer((prev) => ({ ...prev, logo: url })))}
                      style={{ display: 'none' }}
                    />
                    <button
                      type="button"
                      className="ci-btn-upload-sig"
                      onClick={() => logoInputRef.current?.click()}
                    >
                      <Upload size={13} />
                      <span>{customIssuer.logo ? 'Change Logo' : 'Upload Logo'}</span>
                    </button>
                    {customIssuer.logo && (
                      <button
                        type="button"
                        className="ci-btn-remove-sig"
                        onClick={() => setCustomIssuer((prev) => ({ ...prev, logo: '' }))}
                      >
                        Remove
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* 2. Invoice Details & Recipient */}
          <div className="ci-card">
            <div className="ci-card-header">
              <h3>2. Invoice & Client Details</h3>
            </div>

            <div className="ci-grid-2">
              <div className="ci-field">
                <label>Invoice Number</label>
                <input
                  type="text"
                  value={invoiceNumber}
                  onChange={(e) => setInvoiceNumber(e.target.value)}
                />
              </div>

              <div className="ci-field">
                <label>Currency</label>
                <select value={currency} onChange={(e) => setCurrency(e.target.value)}>
                  {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
              </div>

              <div className="ci-field">
                <label>Issue Date</label>
                <input type="date" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} />
              </div>

              <div className="ci-field">
                <label>Due Date</label>
                <input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
              </div>

              <div className="ci-field full-col">
                <label>Client / Customer Name *</label>
                <input
                  type="text"
                  value={client.name}
                  onChange={(e) => setClient({ ...client, name: e.target.value })}
                  placeholder="e.g. John Koech / Acme Corp"
                  required
                />
              </div>

              <div className="ci-field">
                <label>Phone</label>
                <input
                  type="tel"
                  value={client.phone}
                  onChange={(e) => setClient({ ...client, phone: e.target.value })}
                  placeholder="e.g. 0712 345 678"
                />
              </div>

              <div className="ci-field">
                <label>Email</label>
                <input
                  type="email"
                  value={client.email}
                  onChange={(e) => setClient({ ...client, email: e.target.value })}
                  placeholder="client@example.com"
                />
              </div>
            </div>

            <div className="ci-accordion-toggle">
              <button
                type="button"
                className="ci-btn-text"
                onClick={() => setShowExtraClientDetails(!showExtraClientDetails)}
              >
                {showExtraClientDetails ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                <span>{showExtraClientDetails ? 'Hide' : '+ Add'} Company, KRA PIN or Address</span>
              </button>
            </div>

            {showExtraClientDetails && (
              <div className="ci-grid-2 ci-extra-fields">
                <div className="ci-field">
                  <label>Company / Organization</label>
                  <input
                    type="text"
                    value={client.company}
                    onChange={(e) => setClient({ ...client, company: e.target.value })}
                    placeholder="Company Ltd"
                  />
                </div>
                <div className="ci-field">
                  <label>Client KRA PIN / Tax ID</label>
                  <input
                    type="text"
                    value={client.kraPin}
                    onChange={(e) => setClient({ ...client, kraPin: e.target.value.toUpperCase() })}
                    placeholder="P051234567Z"
                  />
                </div>
                <div className="ci-field">
                  <label>Street / Address</label>
                  <input
                    type="text"
                    value={client.address}
                    onChange={(e) => setClient({ ...client, address: e.target.value })}
                    placeholder="Building, Street"
                  />
                </div>
                <div className="ci-field">
                  <label>City & Country</label>
                  <input
                    type="text"
                    value={client.city}
                    onChange={(e) => setClient({ ...client, city: e.target.value })}
                    placeholder="Nairobi"
                  />
                </div>
              </div>
            )}
          </div>

          {/* 3. Line Items */}
          <div className="ci-card">
            <div className="ci-card-header-between">
              <div>
                <h3>3. Line Items</h3>
                <p className="ci-card-sub">
                  {issuerMode === 'rerendet'
                    ? 'Add coffee, farm produce, or custom line items.'
                    : 'Add services, products, hours, or deliverables.'}
                </p>
              </div>
              <button type="button" className="ci-btn-add-item" onClick={() => handleAddItem()}>
                <Plus size={14} />
                <span>Add Item</span>
              </button>
            </div>

            {issuerMode === 'rerendet' && (
              <div className="ci-presets-bar">
                <span className="ci-pb-label">Quick Add:</span>
                <div className="ci-pb-chips">
                  {RERENDET_PRESETS.map((preset, idx) => (
                    <button
                      key={idx}
                      type="button"
                      className="ci-chip"
                      onClick={() => handleAddItem(preset)}
                    >
                      + {preset.name.split(' (')[0]}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="ci-items-table">
              <div className="ci-it-head">
                <span className="ci-col-desc">Description</span>
                <span className="ci-col-qty">Qty</span>
                <span className="ci-col-price">Price ({currency})</span>
                <span className="ci-col-total">Total</span>
                <span className="ci-col-del" />
              </div>

              {items.map((it) => (
                <div key={it.id} className="ci-it-row">
                  <div className="ci-it-desc-col">
                    <input
                      type="text"
                      className="ci-input-title"
                      value={it.name}
                      onChange={(e) => handleItemChange(it.id, 'name', e.target.value)}
                      placeholder={issuerMode === 'rerendet' ? 'e.g. AA Medium Roast 500g' : 'e.g. Web Design / Consulting / Freight'}
                      required
                    />
                    <input
                      type="text"
                      className="ci-input-sub"
                      value={it.description || ''}
                      onChange={(e) => handleItemChange(it.id, 'description', e.target.value)}
                      placeholder="Optional note or specification"
                    />
                  </div>

                  <div className="ci-it-qty-col">
                    <input
                      type="number"
                      min="1"
                      value={it.quantity ?? ''}
                      onFocus={(e) => e.target.select()}
                      onChange={(e) => handleItemChange(it.id, 'quantity', e.target.value)}
                    />
                  </div>

                  <div className="ci-it-price-col">
                    <input
                      type="number"
                      min="0"
                      value={it.unitPrice ?? ''}
                      onFocus={(e) => e.target.select()}
                      placeholder="0"
                      onChange={(e) => handleItemChange(it.id, 'unitPrice', e.target.value)}
                    />
                  </div>

                  <div className="ci-it-total-col">
                    {currency} {((Number(it.quantity) || 0) * (Number(it.unitPrice) || 0)).toLocaleString()}
                  </div>

                  <div className="ci-it-del-col">
                    <button
                      type="button"
                      className="ci-btn-del"
                      onClick={() => handleRemoveItem(it.id)}
                      title="Remove item"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* 4. Totals, Payment & Notes */}
          <div className="ci-card">
            <div className="ci-card-header">
              <h3>4. Totals, Payment & Notes</h3>
            </div>

            <div className="ci-grid-2">
              <div className="ci-field">
                <label>Delivery / Shipping ({currency})</label>
                <input
                  type="number"
                  min="0"
                  value={shippingCost === 0 ? '' : (shippingCost ?? '')}
                  onChange={(e) => setShippingCost(e.target.value === '' ? 0 : Number(e.target.value))}
                  onFocus={(e) => e.target.select()}
                  placeholder="0"
                />
              </div>

              <div className="ci-field">
                <label>Discount ({currency})</label>
                <input
                  type="number"
                  min="0"
                  value={discount === 0 ? '' : (discount ?? '')}
                  onChange={(e) => setDiscount(e.target.value === '' ? 0 : Number(e.target.value))}
                  onFocus={(e) => e.target.select()}
                  placeholder="0"
                />
              </div>

              <div className="ci-field">
                <label>Tax / VAT (%)</label>
                <select value={taxRate} onChange={(e) => setTaxRate(Number(e.target.value))}>
                  <option value={0}>0% (No VAT / Zero-Rated)</option>
                  <option value={16}>16% VAT</option>
                  <option value={8}>8% Tax</option>
                  <option value={5}>5% Tax</option>
                </select>
              </div>

              <div className="ci-field">
                <label>Payment Method</label>
                <select value={paymentMethod} onChange={(e) => setPaymentMethod(e.target.value)}>
                  <option value="MPESA">M-Pesa / Paybill</option>
                  <option value="BANK_TRANSFER">Bank Transfer</option>
                  <option value="CASH">Cash</option>
                  <option value="STRIPE">Card / Online</option>
                  <option value="OTHER">Other</option>
                </select>
              </div>

              <div className="ci-field full-col">
                <label>Payment Instructions</label>
                <input
                  type="text"
                  value={paymentInstructions}
                  onChange={(e) => setPaymentInstructions(e.target.value)}
                  placeholder="e.g. M-Pesa Paybill 516600, Acc 934558 or Bank Account details"
                />
              </div>

              <div className="ci-field full-col">
                <label>Notes / Terms (optional)</label>
                <textarea
                  rows={2}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Any payment terms, project reference, or thank-you note"
                />
              </div>
            </div>
          </div>

          {/* 5. Signature (Optional) */}
          <div className="ci-card">
            <div className="ci-card-header-between">
              <div>
                <h3>5. Authorized Signature (Optional)</h3>
                <p className="ci-card-sub">Include a signature image and signatory name on the document.</p>
              </div>
            </div>

            <div className="ci-signature-box">
              <div className="ci-sig-preview-card">
                {signatureImage ? (
                  <div className="ci-sig-img-wrap">
                    <img src={signatureImage} alt="Authorized Signature" />
                  </div>
                ) : (
                  <div className="ci-sig-placeholder">
                    <FileCheck size={24} />
                    <span>No signature</span>
                  </div>
                )}
              </div>

              <div className="ci-sig-actions">
                <div className="ci-field">
                  <label>Signatory Name & Title</label>
                  <input
                    type="text"
                    value={signatoryName}
                    onChange={(e) => setSignatoryName(e.target.value)}
                    placeholder="e.g. Seth Korir, Director"
                  />
                </div>

                <div className="ci-sig-file-row">
                  <input
                    type="file"
                    ref={sigInputRef}
                    accept="image/*"
                    onChange={(e) => readImageFile(e.target.files?.[0], setSignatureImage)}
                    style={{ display: 'none' }}
                  />
                  <button
                    type="button"
                    className="ci-btn-upload-sig"
                    onClick={() => sigInputRef.current?.click()}
                  >
                    <Upload size={13} />
                    <span>{signatureImage ? 'Change Signature' : 'Upload Signature'}</span>
                  </button>
                  {signatureImage && (
                    <button type="button" className="ci-btn-remove-sig" onClick={() => setSignatureImage('')}>
                      Clear
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* ─── RIGHT: EXACT WYSIWYG INVOICE PREVIEW ─── */}
        <div className="ci-preview-pane">
          <div className="ci-preview-sticky">
            <div className="or-page" style={{ minHeight: 'auto', padding: 0, background: 'transparent' }}>
              <main className="or-sheet" id="admin-create-preview-sheet" ref={invoicePrintRef}>
                <header className="or-band">
                  <div className="or-brand-wrap">
                    {activeIssuer.logo && (
                      <img
                        src={activeIssuer.logo}
                        alt={activeIssuer.name}
                        className="or-logo"
                        onError={(e) => { e.currentTarget.style.display = 'none'; }}
                      />
                    )}
                    <div className="or-brand">
                      <h1>{activeIssuer.name}</h1>
                      <p>
                        {activeIssuer.address || ''}
                        {activeIssuer.address && (activeIssuer.email || activeIssuer.phone) ? <br /> : null}
                        {[activeIssuer.email, activeIssuer.phone].filter(Boolean).join(' · ')}
                        {activeIssuer.kraPin ? (<><br />PIN: {activeIssuer.kraPin}</>) : null}
                      </p>
                    </div>
                  </div>
                  <span className="or-paid is-pending">
                    <i aria-hidden="true" />
                    Due
                  </span>
                </header>

                <section className="or-amount">
                  <small>Amount due</small>
                  <strong>{currency} {fmt(grandTotal)}</strong>
                  <span>Invoice issued {fmtDate(issueDate)}</span>
                </section>

                <dl className="or-meta">
                  <div>
                    <dt>Invoice no.</dt>
                    <dd>{invoiceNumber || '—'}</dd>
                  </div>
                  <div>
                    <dt>Issue date</dt>
                    <dd>{fmtDate(issueDate)}</dd>
                  </div>
                  <div>
                    <dt>Due date</dt>
                    <dd>{fmtDate(dueDate)}</dd>
                  </div>
                </dl>

                <section className="or-parties">
                  <div>
                    <h2>Billed to</h2>
                    <p>
                      <b>{client.name || 'Client Name'}</b>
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
                    const line = qty * unit;
                    return (
                      <div key={item.id || idx} className="or-row">
                        <div>
                          <b>{item.name || 'Line item'}</b>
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
                      <span className="or-k">VAT ({taxRate}%)</span>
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
                    <span>Total due</span>
                    <span>{currency} {fmt(grandTotal)}</span>
                  </div>
                </section>

                {(signatureImage || (signatoryName && !/^authorized (farm )?signatory$/i.test(signatoryName.trim()))) && (
                  <div className="ci-preview-sig">
                    {signatureImage && <img src={signatureImage} alt="Signature" />}
                    {signatoryName && <span>{signatoryName}</span>}
                  </div>
                )}

                <footer className="or-foot">
                  Goods once sold cannot be returned unless damaged in transit or incorrect upon delivery.
                  <br />
                  <br />
                  {notes && !/^thank you for choosing rerendet/i.test(notes.trim()) && (
                    <>
                      {notes}
                      <br />
                      <br />
                    </>
                  )}
                  {(activeIssuer.email || activeIssuer.phone) && (
                    <>
                      <b>Questions about Your Order</b>
                      {[activeIssuer.email, activeIssuer.phone].filter(Boolean).join(' · ')}
                      <br />
                      <br />
                    </>
                  )}
                  {issuerMode === 'rerendet'
                    ? `Thank you for choosing ${activeIssuer.name}.`
                    : 'Thank you for your business.'}
                </footer>
              </main>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default CreateInvoice;
