import React, { useEffect, useState } from 'react';
import { FaLock, FaTimes } from 'react-icons/fa';
import { verifyPassword } from '../../api/api';

const ReauthModal = () => {
  const [pending, setPending] = useState(null); // { resolve, reject, message }
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const handler = (event) => {
      const detail = event?.detail;
      if (!detail || typeof detail.resolve !== 'function') return;
      setPassword('');
      setError('');
      setSubmitting(false);
      setPending(detail);
    };

    window.addEventListener('rerendet:reauth-required', handler);
    return () => window.removeEventListener('rerendet:reauth-required', handler);
  }, []);

  if (!pending) return null;

  const handleCancel = () => {
    const current = pending;
    setPending(null);
    setPassword('');
    setError('');
    if (current?.reject) current.reject(new Error('Re-authentication cancelled'));
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!password) {
      setError('Please enter your password.');
      return;
    }

    setSubmitting(true);
    setError('');
    try {
      const res = await verifyPassword({ password });
      const token = res?.data?.reauthToken;
      if (!res?.data?.success || !token) {
        throw new Error(res?.data?.message || 'Verification failed');
      }
      const current = pending;
      setPending(null);
      setPassword('');
      setError('');
      current.resolve(token);
    } catch (err) {
      setError(err?.response?.data?.message || err?.message || 'Incorrect password');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 10050,
        background: 'rgba(10, 10, 12, 0.72)',
        backdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '1rem'
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="reauth-modal-title"
    >
      <div
        style={{
          width: '100%',
          maxWidth: '420px',
          background: 'var(--bg-surface, #ffffff)',
          color: 'var(--text-main, #1c1917)',
          border: '1px solid var(--border-main, rgba(28, 25, 23, 0.14))',
          borderRadius: '16px',
          boxShadow: '0 24px 48px rgba(0, 0, 0, 0.35)',
          overflow: 'hidden'
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '1rem 1.25rem',
            borderBottom: '1px solid var(--border-main, rgba(28, 25, 23, 0.12))'
          }}
        >
          <h3
            id="reauth-modal-title"
            style={{
              margin: 0,
              fontSize: '1rem',
              fontWeight: 700,
              display: 'flex',
              alignItems: 'center',
              gap: '0.5rem'
            }}
          >
            <FaLock style={{ color: '#D4AF37' }} /> Confirm Your Password
          </h3>
          <button
            type="button"
            onClick={handleCancel}
            aria-label="Close"
            style={{
              background: 'transparent',
              border: 'none',
              color: 'var(--text-muted, #6b7280)',
              cursor: 'pointer',
              padding: '0.25rem',
              fontSize: '0.95rem'
            }}
          >
            <FaTimes />
          </button>
        </div>

        <form onSubmit={handleSubmit} style={{ padding: '1.25rem', display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
          <p style={{ margin: 0, fontSize: '0.88rem', lineHeight: 1.5, color: 'var(--text-muted, #6b7280)' }}>
            {pending.message || 'Sensitive operation: re-enter your password to confirm. This stays active for 5 minutes.'}
          </p>

          {error && (
            <div
              style={{
                padding: '0.65rem 0.85rem',
                borderRadius: '8px',
                background: 'rgba(239, 68, 68, 0.12)',
                border: '1px solid rgba(239, 68, 68, 0.3)',
                color: '#ef4444',
                fontSize: '0.84rem',
                fontWeight: 600
              }}
            >
              {error}
            </div>
          )}

          <input
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Enter your current password"
            autoFocus
            disabled={submitting}
            style={{
              width: '100%',
              padding: '0.75rem 0.9rem',
              borderRadius: '10px',
              border: '1px solid var(--border-main, rgba(28, 25, 23, 0.18))',
              background: 'var(--bg-deep, #f5f0e8)',
              color: 'var(--text-main, #1c1917)',
              fontSize: '0.92rem',
              boxSizing: 'border-box',
              outline: 'none'
            }}
          />

          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.6rem', marginTop: '0.25rem' }}>
            <button
              type="button"
              onClick={handleCancel}
              disabled={submitting}
              style={{
                padding: '0.6rem 1rem',
                borderRadius: '9px',
                border: '1px solid var(--border-main, rgba(28, 25, 23, 0.16))',
                background: 'transparent',
                color: 'var(--text-main, #1c1917)',
                fontSize: '0.85rem',
                fontWeight: 600,
                cursor: 'pointer'
              }}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || !password}
              style={{
                padding: '0.6rem 1.15rem',
                borderRadius: '9px',
                border: 'none',
                background: '#D4AF37',
                color: '#14110f',
                fontSize: '0.85rem',
                fontWeight: 700,
                cursor: submitting || !password ? 'not-allowed' : 'pointer',
                opacity: submitting || !password ? 0.6 : 1
              }}
            >
              {submitting ? 'Verifying…' : 'Confirm & Continue'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};

export default ReauthModal;
