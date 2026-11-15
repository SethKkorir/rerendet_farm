// client/src/components/Account/WalletTab.jsx — M-Pesa Payment Suite
import React, { useState, useContext, useEffect } from 'react';
import { AppContext } from '../../context/AppContext';
import {
  FaMobileAlt, FaLock, FaShieldAlt, FaPhone, FaCheck,
  FaTimes, FaEye, FaEyeSlash, FaEdit
} from 'react-icons/fa';

const WalletTab = ({ onNavigate }) => {
  const { user, updateUserProfile, showSuccess, showError } = useContext(AppContext);

  const [isEditingMpesa, setIsEditingMpesa] = useState(false);
  const [saving, setSaving] = useState(false);
  const [inputPhone, setInputPhone] = useState('');
  const [showFullNumber, setShowFullNumber] = useState(false);

  // Read current saved phone without any hardcoded dummy data
  const currentPhone = user?.wallet?.mpesaPhone || user?.phone || '';

  // Synchronize input when editing opens or user updates
  useEffect(() => {
    setInputPhone(currentPhone);
  }, [currentPhone, isEditingMpesa]);

  // Real account holder name — NO dummy fallback
  const fullName = user
    ? [user.firstName, user.lastName].filter(Boolean).join(' ') || user.email || 'Customer'
    : 'Account Holder';

  // Format phone mask safely (e.g. +254 748 ••• 623)
  const formatMaskedPhone = (phone) => {
    if (!phone) return '';
    const clean = String(phone).replace(/\s+/g, '');
    if (clean.length < 8) return clean;
    const start = clean.slice(0, Math.min(6, clean.length - 4));
    const end = clean.slice(-3);
    return `${start} ••• ${end}`;
  };

  const handleOpenEdit = () => {
    setInputPhone(currentPhone);
    setIsEditingMpesa(true);
  };

  const handleSaveMpesa = async (e) => {
    e.preventDefault();
    const clean = inputPhone.trim();
    const digitsOnly = clean.replace(/[^0-9]/g, '');

    if (!digitsOnly || digitsOnly.length < 9) {
      showError?.('Please enter a valid Safaricom phone number (at least 9 digits)');
      return;
    }

    setSaving(true);
    try {
      await updateUserProfile({
        phone: clean,
        mpesaPhone: clean,
        wallet: {
          ...user?.wallet,
          mpesaPhone: clean
        }
      });
      showSuccess?.('M-Pesa number saved successfully');
      setIsEditingMpesa(false);
    } catch (err) {
      showError?.(err.message || 'Failed to update M-Pesa number');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="ord-luxury-canvas" style={{ padding: 0 }}>
      {/* ══ Header Row ══ */}
      <div style={{ marginBottom: '1.5rem' }}>
        <span className="rc-dash-eyebrow">— CHECKOUT PREFERENCES</span>
        <h2 className="rc-dash-title">M-Pesa Express Line</h2>
        <p className="rc-dash-sub">
          Manage the mobile line used for instant 1-tap PIN prompts at checkout.
        </p>
      </div>

      {/* ══ Hero M-Pesa Card ══ */}
      {currentPhone ? (
        <div className="rc-mpesa-hero-card">
          {/* Top: Icon + Brand + Active Badge */}
          <div className="rc-mpesa-hero-top">
            <div className="rc-mpesa-brand-tag">
              <FaMobileAlt style={{ fontSize: '1.1rem' }} />
              <span>LIPA NA M-PESA</span>
            </div>

            <span className="rc-badge-preferred">
              <FaCheck style={{ fontSize: '0.65rem' }} /> ACTIVE CHECKOUT LINE
            </span>
          </div>

          {/* Middle: Linked Phone Number + Reveal Toggle */}
          <div>
            <span className="rc-mpesa-holder-label" style={{ color: '#C5A065' }}>
              LINKED PHONE NUMBER
            </span>
            <div className="rc-mpesa-number-display" style={{ display: 'flex', alignItems: 'center', gap: '14px', flexWrap: 'wrap' }}>
              <span>{showFullNumber ? currentPhone : formatMaskedPhone(currentPhone)}</span>
              <button
                type="button"
                onClick={() => setShowFullNumber(prev => !prev)}
                title={showFullNumber ? 'Hide full number' : 'Show full number'}
                style={{
                  background: 'rgba(255, 255, 255, 0.1)',
                  border: '1px solid rgba(202, 160, 88, 0.3)',
                  color: '#CAA058',
                  borderRadius: '8px',
                  padding: '4px 8px',
                  cursor: 'pointer',
                  display: 'inline-flex',
                  alignItems: 'center',
                  fontSize: '0.85rem'
                }}
              >
                {showFullNumber ? <FaEyeSlash /> : <FaEye />}
              </button>
            </div>
          </div>

          {/* Bottom: Account Holder + Secure Checkout */}
          <div className="rc-mpesa-hero-bottom">
            <div>
              <span className="rc-mpesa-holder-label">
                ACCOUNT HOLDER
              </span>
              <div className="rc-mpesa-holder-name">
                {fullName}
              </div>
            </div>

            <div className="rc-mpesa-secure-badge">
              <FaLock style={{ fontSize: '0.72rem' }} />
              <span>Safaricom Daraja 256-bit</span>
            </div>
          </div>
        </div>
      ) : (
        /* Empty State: No Number Linked */
        <div className="rc-card-white" style={{ padding: '2.5rem 2rem', textAlign: 'center', marginBottom: '1.5rem', borderRadius: '18px', border: '1.5px dashed var(--cust-border, #E2D9CF)' }}>
          <div style={{ width: '56px', height: '56px', borderRadius: '50%', background: 'rgba(202, 160, 88, 0.12)', color: '#CAA058', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 1rem', fontSize: '1.4rem' }}>
            <FaMobileAlt />
          </div>
          <h3 style={{ fontSize: '1.15rem', fontWeight: 700, color: 'var(--cust-text, #1E140E)', margin: '0 0 0.5rem' }}>
            No M-Pesa line linked yet
          </h3>
          <p style={{ fontSize: '0.88rem', color: 'var(--cust-text-muted, #665548)', maxWidth: '420px', margin: '0 auto 1.5rem', lineHeight: 1.5 }}>
            Link your Safaricom number to receive instant PIN prompts directly on your phone whenever you checkout.
          </p>
          <button
            type="button"
            className="rc-btn-gold"
            onClick={handleOpenEdit}
            style={{ margin: '0 auto' }}
          >
            <FaPhone style={{ fontSize: '0.78rem' }} /> Link M-Pesa Number
          </button>
        </div>
      )}

      {/* ══ Single Clean Action Button (When not editing and number exists) ══ */}
      {currentPhone && !isEditingMpesa && (
        <div style={{ marginBottom: '2rem' }}>
          <button
            type="button"
            className="rc-btn-gold"
            onClick={handleOpenEdit}
          >
            <FaEdit style={{ fontSize: '0.82rem' }} /> Change M-Pesa Number
          </button>
        </div>
      )}

      {/* ══ Inline Edit Form (When Active) ══ */}
      {isEditingMpesa && (
        <div className="rc-card-white" style={{ padding: '1.75rem', marginBottom: '2rem', borderRadius: '16px', border: '1px solid var(--cust-border, #E2D9CF)' }}>
          <h3 style={{ fontSize: '1.05rem', fontWeight: 700, color: 'var(--cust-text, #1E140E)', margin: '0 0 0.35rem' }}>
            {currentPhone ? 'Update M-Pesa Line' : 'Link M-Pesa Line'}
          </h3>
          <p style={{ fontSize: '0.84rem', color: 'var(--cust-text-muted, #665548)', margin: '0 0 1.25rem' }}>
            Enter your Safaricom mobile number. Official STK PIN prompts will be sent to this line during checkout.
          </p>

          <form onSubmit={handleSaveMpesa} style={{ display: 'flex', flexDirection: 'column', gap: '1rem', maxWidth: '420px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: '#8E7D70', marginBottom: '0.45rem' }}>
                Safaricom Mobile Number *
              </label>
              <input
                type="tel"
                value={inputPhone}
                onChange={(e) => setInputPhone(e.target.value)}
                placeholder="e.g. 0712345678 or 254712345678"
                required
                className="ord-search-minimal-input"
                style={{ borderRadius: '10px', padding: '0.75rem 1rem', width: '100%', fontSize: '0.95rem', fontWeight: 600 }}
                autoFocus
              />
            </div>

            <div style={{ display: 'flex', gap: '0.75rem', marginTop: '0.25rem' }}>
              <button
                type="button"
                className="rc-btn-white"
                onClick={() => setIsEditingMpesa(false)}
                disabled={saving}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rc-btn-gold"
                disabled={saving}
              >
                {saving ? 'Saving…' : 'Save number'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ══ Security & Help Callout ══ */}
      <div className="rc-card-white" style={{ display: 'flex', alignItems: 'center', gap: '0.85rem', padding: '1rem 1.35rem', borderRadius: '14px', border: '1px solid var(--cust-border, #E2D9CF)', marginTop: '1rem' }}>
        <div style={{
          width: '32px',
          height: '32px',
          borderRadius: '50%',
          background: 'rgba(202, 160, 88, 0.12)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: '#B58838',
          fontSize: '0.85rem',
          flexShrink: 0
        }}>
          <FaShieldAlt />
        </div>
        <p style={{ fontSize: '0.82rem', color: 'var(--cust-text-muted, #665548)', margin: 0, lineHeight: 1.45 }}>
          <strong>Safaricom Daraja Protection:</strong> We never store your M-Pesa PIN. Payment requests are authorized directly on your mobile device.
        </p>
      </div>
    </div>
  );
};

export default WalletTab;
