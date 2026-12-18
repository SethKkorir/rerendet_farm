import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import API from '../api/api';
import './Unsubscribe.css';

const Unsubscribe = () => {
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token') || '';

  const [status, setStatus] = useState(token ? 'loading' : 'manual');
  // 'loading' | 'confirm' | 'unsubscribed' | 'resubscribed' | 'manual' | 'error'
  const [maskedEmail, setMaskedEmail] = useState('');
  const [manualEmail, setManualEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');

  useEffect(() => {
    if (!token) {
      setStatus('manual');
      return;
    }

    let cancelled = false;
    const loadInfo = async () => {
      setStatus('loading');
      setErrorMessage('');
      try {
        const res = await API.get(`/newsletter/unsubscribe-info?token=${encodeURIComponent(token)}`);
        if (cancelled) return;
        const data = res.data?.data || {};
        setMaskedEmail(data.maskedEmail || '');
        setStatus(data.isSubscribed ? 'confirm' : 'unsubscribed');
      } catch (err) {
        if (cancelled) return;
        setErrorMessage(err.response?.data?.message || 'This unsubscribe link is invalid or has expired.');
        setStatus('error');
      }
    };

    loadInfo();
    return () => { cancelled = true; };
  }, [token]);

  const handleConfirmUnsubscribe = async (e) => {
    if (e) e.preventDefault();
    setSubmitting(true);
    setErrorMessage('');
    try {
      const payload = token ? { token } : { email: manualEmail.trim() };
      const res = await API.post('/newsletter/unsubscribe', payload);
      const data = res.data?.data || {};
      if (data.maskedEmail) setMaskedEmail(data.maskedEmail);
      setStatus('unsubscribed');
    } catch (err) {
      setErrorMessage(err.response?.data?.message || 'Could not process your request. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleResubscribe = async () => {
    setSubmitting(true);
    setErrorMessage('');
    try {
      const payload = token ? { token } : { email: manualEmail.trim() };
      const res = await API.post('/newsletter/resubscribe', payload);
      const data = res.data?.data || {};
      if (data.maskedEmail) setMaskedEmail(data.maskedEmail);
      setStatus('resubscribed');
    } catch (err) {
      setErrorMessage(err.response?.data?.message || 'Could not re-subscribe. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="unsub-page">
      <div className="unsub-card">
        <Link to="/" className="unsub-brand">
          <img src="/rerendet-logo.png" alt="Rerendet Coffee" className="unsub-logo" />
        </Link>

        {status === 'loading' && (
          <div className="unsub-body">
            <h1>Verifying your link…</h1>
            <p>Please wait a moment while we check your email preferences.</p>
          </div>
        )}

        {status === 'confirm' && (
          <div className="unsub-body">
            <h1>Unsubscribe from Marketing Emails</h1>
            <p>
              Stop receiving newsletters, offers, and promotional updates for{' '}
              <strong>{maskedEmail || 'your email address'}</strong>.
            </p>
            <p className="unsub-note">
              You will still receive essential transactional emails such as order receipts, delivery updates, and account security codes.
            </p>
            {errorMessage && <div className="unsub-error">{errorMessage}</div>}
            <div className="unsub-actions">
              <button
                type="button"
                className="unsub-btn unsub-btn--primary"
                onClick={handleConfirmUnsubscribe}
                disabled={submitting}
              >
                {submitting ? 'Updating…' : 'Confirm Unsubscribe'}
              </button>
              <Link to="/" className="unsub-btn unsub-btn--ghost">
                Keep Me Subscribed
              </Link>
            </div>
          </div>
        )}

        {status === 'manual' && (
          <form className="unsub-body" onSubmit={handleConfirmUnsubscribe}>
            <h1>Unsubscribe from Marketing Emails</h1>
            <p>
              Enter your email address below to opt out of Rerendet Coffee newsletters and promotional emails.
            </p>
            {errorMessage && <div className="unsub-error">{errorMessage}</div>}
            <input
              type="email"
              required
              value={manualEmail}
              onChange={(e) => setManualEmail(e.target.value)}
              placeholder="you@example.com"
              className="unsub-input"
              disabled={submitting}
            />
            <p className="unsub-note">
              Transactional emails like order confirmations and security codes will not be affected.
            </p>
            <div className="unsub-actions">
              <button
                type="submit"
                className="unsub-btn unsub-btn--primary"
                disabled={submitting || !manualEmail.trim()}
              >
                {submitting ? 'Updating…' : 'Unsubscribe'}
              </button>
              <Link to="/" className="unsub-btn unsub-btn--ghost">
                Return to Store
              </Link>
            </div>
          </form>
        )}

        {status === 'unsubscribed' && (
          <div className="unsub-body">
            <h1>You’re Unsubscribed</h1>
            <p>
              <strong>{maskedEmail || 'Your email address'}</strong> has been removed from our marketing and promotional mailing list.
            </p>
            <p className="unsub-note">
              Order confirmations, receipts, and account security emails will continue normally.
            </p>
            {errorMessage && <div className="unsub-error">{errorMessage}</div>}
            <div className="unsub-actions">
              <button
                type="button"
                className="unsub-btn unsub-btn--outline"
                onClick={handleResubscribe}
                disabled={submitting}
              >
                {submitting ? 'Updating…' : 'Changed your mind? Resubscribe'}
              </button>
              <Link to="/" className="unsub-btn unsub-btn--ghost">
                Back to Rerendet Coffee
              </Link>
            </div>
          </div>
        )}

        {status === 'resubscribed' && (
          <div className="unsub-body">
            <h1>You’re Back on the List</h1>
            <p>
              <strong>{maskedEmail || 'Your email address'}</strong> is subscribed to Rerendet Coffee newsletters and seasonal releases again.
            </p>
            <div className="unsub-actions">
              <Link to="/" className="unsub-btn unsub-btn--primary">
                Explore Our Coffees
              </Link>
            </div>
          </div>
        )}

        {status === 'error' && (
          <div className="unsub-body">
            <h1>Invalid Unsubscribe Link</h1>
            <p>{errorMessage}</p>
            <div className="unsub-actions">
              <button
                type="button"
                className="unsub-btn unsub-btn--primary"
                onClick={() => { setErrorMessage(''); setStatus('manual'); }}
              >
                Unsubscribe by Email
              </button>
              <Link to="/" className="unsub-btn unsub-btn--ghost">
                Return to Store
              </Link>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default Unsubscribe;
