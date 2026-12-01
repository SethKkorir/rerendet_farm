// client/src/components/Checkout/RefundPolicyModal.jsx — In-Checkout Returns & Refund Policy Popup
import React, { useEffect } from 'react';
import {
  FaTimes,
  FaCheck
} from 'react-icons/fa';
import './RefundPolicyModal.css';

const DEFAULT_REFUND_POLICY = {
  title: 'Returns & Refund Policy',
  subtitle: 'We stand behind the artisan craftsmanship of every roast. Review our guarantee without leaving checkout.',
  sections: [
    {
      heading: '1. 100% Highland Freshness Guarantee',
      body: 'Because our specialty-grade Arabica is freshly roasted to order and packaged as a perishable artisan food product, change-of-mind returns are not accepted once unsealed. However, we guarantee complete satisfaction regarding roast freshness, pouch integrity, and order accuracy.'
    },
    {
      heading: '2. Qualifying Situations for Replacement or Refund',
      body: 'You qualify for an immediate, complimentary replacement or full refund in any of the following events:',
      bullets: [
        'Damaged or ruptured packaging sustained during courier transit.',
        'Incorrect product, size, or roast profile differing from your confirmed checkout invoice.',
        'Verified batch roasting quality defects reported within 7 days of parcel handover.'
      ]
    },
    {
      heading: '3. How to Request Resolution',
      body: 'Please notify our roastery team within 7 calendar days of delivery with your order or tracking code and a quick photo of the pouch. We process requests within 24 hours via email or our support team.'
    },
    {
      heading: '4. Refund Processing Timelines',
      body: 'Approved reimbursements are issued via the original payment channel:',
      bullets: [
        'M-Pesa Reimbursements: Credited directly to your phone number within 24 to 48 business hours.',
        'Card Refunds: Processed through the gateway back to your originating statement within 3 to 5 business days.'
      ]
    }
  ]
};

const RefundPolicyModal = ({ isOpen, onClose, publicSettings }) => {
  // Close on Escape key press
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = originalOverflow;
    };
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  // Custom policy from Settings if provided by store admin
  const customPolicyMarkdown = publicSettings?.policies?.refundPolicy;
  const hasCustomMarkdown = customPolicyMarkdown && customPolicyMarkdown.trim().length > 30 && !/updating|updated/i.test(customPolicyMarkdown);

  const handleOverlayClick = (e) => {
    if (e.target === e.currentTarget) {
      onClose();
    }
  };

  return (
    <div
      className="chk-policy-modal-overlay"
      onClick={handleOverlayClick}
      role="dialog"
      aria-modal="true"
      aria-labelledby="chk-policy-title"
    >
      <div className="chk-policy-modal">
        {/* Modal Header */}
        <div className="chk-policy-header">
          <div className="chk-policy-top-row">
            <h2 id="chk-policy-title" className="chk-policy-title">
              Returns &amp; Refund Policy
            </h2>
            <button
              type="button"
              className="chk-policy-close-btn"
              onClick={onClose}
              aria-label="Close refund policy"
            >
              <FaTimes />
            </button>
          </div>
          <p className="chk-policy-subtitle">
            We stand behind the artisan craftsmanship of every roast. Review our guarantee without leaving checkout.
          </p>
        </div>

        {/* Modal Scrollable Content */}
        <div className="chk-policy-body">
          {/* Policy Text Wrap */}
          <div className="chk-policy-text-wrap">
            {hasCustomMarkdown ? (
              <div
                dangerouslySetInnerHTML={{
                  __html: customPolicyMarkdown
                    .replace(/\n/g, '<br/>')
                    .replace(/## (.*)/g, '<h3>$1</h3>')
                    .replace(/# (.*)/g, '<h2>$1</h2>')
                }}
              />
            ) : (
              <>
                {DEFAULT_REFUND_POLICY.sections.map((sec, idx) => (
                  <div key={idx} className="chk-policy-section">
                    <h3>{sec.heading}</h3>
                    <p>{sec.body}</p>
                    {sec.bullets && (
                      <ul>
                        {sec.bullets.map((b, bIdx) => (
                          <li key={bIdx}>{b}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                ))}
              </>
            )}

            <div className="chk-policy-callout">
              <strong>Peace of Mind Promise:</strong> If anything about your coffee does not meet the exceptional standard we promise, our roastery concierge will replace it promptly or issue a full refund.
            </div>
          </div>
        </div>

        {/* Modal Footer */}
        <div className="chk-policy-footer" style={{ justifyContent: 'center' }}>
          <button
            type="button"
            className="chk-policy-understand-btn"
            onClick={onClose}
          >
            <FaCheck />
            <span>I Understand &amp; Agree</span>
          </button>
        </div>
      </div>
    </div>
  );
};

export default RefundPolicyModal;
