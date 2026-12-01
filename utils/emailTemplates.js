let FRONTEND_URL = process.env.FRONTEND_URL;

// Force healing: If FRONTEND_URL is empty or points to localhost/127.0.0.1, prioritize the hosted Vercel address
if (!FRONTEND_URL || FRONTEND_URL.includes('localhost') || FRONTEND_URL.includes('127.0.0.1')) {
  FRONTEND_URL = 'https://rerendet-farm.vercel.app';
}

const ADMIN_PANEL_URL = FRONTEND_URL;
const DEFAULT_LOGO_URL = 'https://res.cloudinary.com/dln2pifwf/image/upload/v1779294419/rerendet-coffee/products/pb7indr2rhu7fnhh3jjh.png';
const INSTAGRAM_URL = 'https://www.instagram.com/rerendetcoffee';
const SUPPORT_PHONE = '+254 705 684 984';
const SUPPORT_EMAIL = 'info@rerendetcoffee.com';
const STORE_LOCATION = 'Bomet, Kenya';

// Rerendet Coffee Signature Palette (Warm Ivory · Deep Espresso · Highland Gold)
const C = {
  canvas: '#F5F1EA',
  card: '#FFFFFF',
  surface: '#FAF7F2',
  border: '#E7DFD3',
  borderLight: '#F0EAE0',
  espresso: '#1C120C',
  ink: '#2B211A',
  muted: '#6B5E54',
  dim: '#96897E',
  gold: '#C59B43',
  goldDark: '#9A7426',
  danger: '#9F2B2B',
  dangerBg: '#FDF6F6',
  dangerBorder: '#E8C5C5',
  warnText: '#8A5A12',
  warnBg: '#FBF7EE',
  warnBorder: '#E6D3A7'
};

/**
 * Centered Official Brand Header Lockup
 */
const getBrandLockup = (logoUrl) => {
  const imgSource = logoUrl || `${FRONTEND_URL}/rerendet-logo.png` || DEFAULT_LOGO_URL;
  return `
    <table align="center" border="0" cellpadding="0" cellspacing="0" style="margin: 0 auto; text-align: center;">
      <tr>
        <td align="center" style="vertical-align: middle; text-align: center;">
          <img src="${imgSource}" alt="Rerendet Coffee" width="132" style="display: block; max-width: 136px; height: auto; margin: 0 auto; border: 0; outline: none; text-decoration: none;" />
        </td>
      </tr>
    </table>
  `;
};

/**
 * Clean email-safe item & summary rows using tables (never breaks in Outlook/Gmail)
 */
const renderItemsTable = (items = []) => {
  if (!Array.isArray(items) || items.length === 0) return '';
  return `
    <table width="100%" border="0" cellpadding="0" cellspacing="0" style="border-collapse: collapse;">
      ${items.map((item) => {
        const qty = item.quantity || item.qty || 1;
        const unitPrice = item.price !== undefined ? item.price : (item.unitPrice || 0);
        const variant = [item.size || '250g', item.grind || ''].filter(Boolean).join(' · ');
        return `
          <tr>
            <td style="padding: 11px 0; border-bottom: 1px solid ${C.borderLight}; vertical-align: top;">
              <div style="font-size: 14px; font-weight: 600; color: ${C.espresso}; line-height: 1.35;">${item.name || 'Highland Coffee'}</div>
              <div style="font-size: 12.5px; color: ${C.muted}; margin-top: 2px;">${variant ? `${variant} &middot; ` : ''}Qty ${qty}</div>
            </td>
            <td align="right" style="padding: 11px 0 11px 12px; border-bottom: 1px solid ${C.borderLight}; vertical-align: top; white-space: nowrap; font-size: 14px; font-weight: 600; color: ${C.espresso};">
              KES ${(Number(unitPrice) * Number(qty)).toLocaleString()}
            </td>
          </tr>
        `;
      }).join('')}
    </table>
  `;
};

/**
 * Base Email Template — Editorial, Quiet Luxury Coffeehouse
 * Warm ivory canvas, crisp white card, thin highland-gold top accent,
 * deep espresso typography & buttons, zero badges, zero icons.
 */
const getBaseTemplate = (title, content, options = {}) => {
  const logoUrl = options.logoUrl || DEFAULT_LOGO_URL;

  return `
    <!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1.0">
      <title>${title}</title>
      <link rel="preconnect" href="https://fonts.googleapis.com">
      <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
      <link href="https://fonts.googleapis.com/css2?family=Playfair+Display:ital,wght@0,500;0,600;1,400&family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap" rel="stylesheet">
      <style>
        body, table, td, p, a, li, blockquote {
          -webkit-text-size-adjust: 100%;
          -ms-text-size-adjust: 100%;
        }
        body {
          margin: 0;
          padding: 0;
          background-color: ${C.canvas};
          font-family: 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
          -webkit-font-smoothing: antialiased;
          color: ${C.ink};
        }
        .outer-wrapper {
          width: 100%;
          background-color: ${C.canvas};
          padding: 36px 16px;
          box-sizing: border-box;
        }
        .card-container {
          max-width: 580px;
          margin: 0 auto;
          background-color: ${C.card};
          border-top: 3px solid ${C.gold};
          border-left: 1px solid ${C.border};
          border-right: 1px solid ${C.border};
          border-bottom: 1px solid ${C.border};
          border-radius: 6px;
          overflow: hidden;
        }
        .brand-header {
          padding: 34px 36px 22px;
          text-align: center;
          border-bottom: 1px solid ${C.borderLight};
        }
        .card-body {
          padding: 30px 36px 32px;
          color: ${C.ink};
          line-height: 1.65;
          font-size: 14.5px;
          background-color: ${C.card};
        }
        .hero-title {
          font-family: 'Playfair Display', Georgia, 'Times New Roman', serif;
          font-size: 28px;
          font-weight: 500;
          color: ${C.espresso};
          text-align: left;
          margin: 0 0 10px 0;
          line-height: 1.25;
          letter-spacing: -0.2px;
        }
        .hero-subtitle {
          font-size: 14.5px;
          color: ${C.muted};
          text-align: left;
          margin: 0 0 24px 0;
          line-height: 1.65;
        }
        .cta-btn {
          display: inline-block;
          background-color: ${C.espresso};
          color: #FFFFFF !important;
          padding: 13px 28px;
          border-radius: 6px;
          text-decoration: none;
          font-weight: 600;
          text-align: center;
          font-size: 14px;
          letter-spacing: 0.2px;
        }
        .cta-btn-secondary {
          display: inline-block;
          background-color: transparent;
          border: 1px solid ${C.espresso};
          color: ${C.espresso} !important;
          padding: 11px 24px;
          border-radius: 6px;
          text-decoration: none;
          font-weight: 600;
          text-align: center;
          font-size: 13.5px;
        }
        .surface-box {
          background-color: ${C.surface};
          border: 1px solid ${C.border};
          border-radius: 6px;
          padding: 20px 22px;
          margin: 20px 0;
        }
        .code-card {
          background-color: ${C.surface};
          border: 1px solid ${C.border};
          border-radius: 6px;
          padding: 24px 20px;
          text-align: center;
          margin: 22px 0;
        }
        .code-digits {
          font-family: 'SF Mono', 'JetBrains Mono', Menlo, Consolas, monospace;
          font-size: 34px;
          font-weight: 700;
          letter-spacing: 10px;
          color: ${C.espresso};
          display: block;
          padding-left: 10px;
        }
        .code-caption {
          display: block;
          color: ${C.muted};
          font-size: 12px;
          font-weight: 500;
          margin-top: 8px;
        }
        .eyebrow {
          font-size: 11px;
          font-weight: 700;
          color: ${C.muted};
          text-transform: uppercase;
          letter-spacing: 0.9px;
          display: block;
          margin-bottom: 8px;
        }
        .card-footer {
          background-color: ${C.surface};
          border-top: 1px solid ${C.borderLight};
          padding: 24px 36px 28px;
          text-align: center;
          font-size: 12.5px;
          color: ${C.muted};
          line-height: 1.75;
        }
        @media only screen and (max-width: 600px) {
          .outer-wrapper { padding: 14px 8px !important; }
          .card-container { width: 100% !important; }
          .brand-header { padding: 24px 20px 18px !important; }
          .card-body { padding: 22px 20px 24px !important; }
          .card-footer { padding: 20px 20px 24px !important; }
          .hero-title { font-size: 24px !important; }
          .code-digits { font-size: 28px !important; letter-spacing: 6px !important; }
          .cta-btn, .cta-btn-secondary { display: block !important; width: 100% !important; box-sizing: border-box !important; }
        }
      </style>
    </head>
    <body>
      <div class="outer-wrapper">
        <div class="card-container">

          <!-- Brand Header -->
          <div class="brand-header">
            <a href="${FRONTEND_URL}" target="_blank" style="text-decoration: none;">
              ${getBrandLockup(logoUrl)}
            </a>
          </div>

          <!-- Main Body -->
          <div class="card-body">
            ${content}
          </div>

          <!-- Editorial Footer -->
          <div class="card-footer">
            <p style="margin: 0 0 12px; color: ${C.muted};">
              Questions? Reply directly to this email or reach us at
              <a href="mailto:${SUPPORT_EMAIL}" style="color: ${C.espresso}; text-decoration: underline;">${SUPPORT_EMAIL}</a>
              &middot; ${SUPPORT_PHONE}
            </p>

            <p style="margin: 0 0 14px; font-size: 12px; color: ${C.muted};">
              <a href="${FRONTEND_URL}/shipping-policy" target="_blank" style="color: ${C.goldDark}; text-decoration: none; margin: 0 6px;">Shipping</a> &middot;
              <a href="${FRONTEND_URL}/refund-policy" target="_blank" style="color: ${C.goldDark}; text-decoration: none; margin: 0 6px;">Returns</a> &middot;
              <a href="${FRONTEND_URL}/terms-conditions" target="_blank" style="color: ${C.goldDark}; text-decoration: none; margin: 0 6px;">Terms</a> &middot;
              <a href="${FRONTEND_URL}/privacy-policy" target="_blank" style="color: ${C.goldDark}; text-decoration: none; margin: 0 6px;">Privacy</a> &middot;
              <a href="${INSTAGRAM_URL}" target="_blank" style="color: ${C.goldDark}; text-decoration: none; margin: 0 6px;">Instagram</a>
            </p>

            <p style="margin: 0; font-size: 11.5px; color: ${C.dim};">
              Rerendet Coffee &middot; ${STORE_LOCATION} &nbsp;&middot;&nbsp;
              <a href="${FRONTEND_URL}/account" style="color: ${C.dim}; text-decoration: underline;">Manage preferences</a>
            </p>
          </div>

        </div>
      </div>
    </body>
    </html>
  `;
};

// ── 1. VERIFICATION EMAIL ────────────────────────────────────────────────────
export const getVerificationEmail = (name, code, logoUrl) => {
  const content = `
    <h1 class="hero-title">Verify your email</h1>
    <p class="hero-subtitle">
      Hi ${name || 'there'}, enter the 6-digit code below to verify your email address and complete sign-in.
    </p>

    <div class="code-card">
      <span class="code-digits">${code}</span>
      <span class="code-caption">Valid for 10 minutes</span>
    </div>

    <p style="font-size: 13px; color: ${C.muted}; margin: 18px 0 0; line-height: 1.6;">
      If you did not request this code, you can safely ignore this message.
    </p>
  `;
  return getBaseTemplate('Verify Your Email - Rerendet Coffee', content, { logoUrl });
};

// ── 2. WELCOME EMAIL ─────────────────────────────────────────────────────────
export const getWelcomeEmail = (name, loginUrl, logoUrl) => {
  const firstName = name || 'Friend';
  const content = `
    <h1 class="hero-title">Karibu, ${firstName}.</h1>
    <p class="hero-subtitle">
      Your Rerendet Coffee account is ready. Freshly roasted highland Arabica from Bomet, roasted to order and delivered to your door.
    </p>

    <div class="surface-box">
      <table width="100%" border="0" cellpadding="0" cellspacing="0" style="border-collapse: collapse;">
        <tr>
          <td style="padding: 8px 0; border-bottom: 1px solid ${C.borderLight};">
            <strong style="color: ${C.espresso}; font-size: 13.5px;">Order in minutes</strong>
            <div style="color: ${C.muted}; font-size: 13px; margin-top: 2px;">Fast checkout with M-Pesa Express or Paybill.</div>
          </td>
        </tr>
        <tr>
          <td style="padding: 10px 0; border-bottom: 1px solid ${C.borderLight};">
            <strong style="color: ${C.espresso}; font-size: 13.5px;">Live delivery tracking</strong>
            <div style="color: ${C.muted}; font-size: 13px; margin-top: 2px;">Follow every batch from roastery to doorstep.</div>
          </td>
        </tr>
        <tr>
          <td style="padding: 10px 0 2px;">
            <strong style="color: ${C.espresso}; font-size: 13.5px;">Saved history</strong>
            <div style="color: ${C.muted}; font-size: 13px; margin-top: 2px;">Reorder your favourite roast and grind in one click.</div>
          </td>
        </tr>
      </table>
    </div>

    <div style="margin: 26px 0 6px;">
      <a href="${loginUrl || `${FRONTEND_URL}/#coffee-shop`}" class="cta-btn">Explore our coffee</a>
    </div>
  `;
  return getBaseTemplate('Welcome to Rerendet Coffee', content, { logoUrl });
};

// ── 3. RESET PASSWORD EMAIL ──────────────────────────────────────────────────
export const getResetPasswordEmail = (name, code, logoUrl, resetUrl = '') => {
  const content = `
    <h1 class="hero-title">Reset your password</h1>
    <p class="hero-subtitle">
      Hi ${name || 'there'}, we received a request to reset your Rerendet Coffee password. Use the button or one-time code below to continue.
    </p>

    ${resetUrl ? `
      <div style="margin: 22px 0;">
        <a href="${resetUrl}" class="cta-btn">Reset password</a>
      </div>
    ` : ''}

    <div class="code-card">
      <span class="code-digits">${code}</span>
      <span class="code-caption">Or enter this 6-digit code manually &middot; Expires in 15 minutes</span>
    </div>

    <p style="font-size: 13px; color: ${C.muted}; margin: 18px 0 0; line-height: 1.6;">
      If you did not request a password reset, you can safely ignore this email and your password will remain unchanged.
    </p>
  `;
  return getBaseTemplate('Reset Your Password - Rerendet Coffee', content, { logoUrl });
};

// ── 4. ORDER CONFIRMATION EMAIL ──────────────────────────────────────────────
export const getOrderConfirmationEmail = (name, orderNumber, items = [], total = 0, trackingNumber, logoUrl, orderId = null) => {
  const content = `
    <h1 class="hero-title">Order received</h1>
    <p class="hero-subtitle">
      Thank you, ${name || 'Valued Customer'}. We have received Order <strong>#${orderNumber}</strong> and our roastery in Bomet is preparing your beans.
    </p>

    ${trackingNumber ? `
      <div class="surface-box" style="text-align: center;">
        <span class="eyebrow">Tracking Code</span>
        <span style="font-family: monospace; font-size: 24px; font-weight: 700; color: ${C.espresso}; letter-spacing: 4px;">${trackingNumber}</span>
        <div style="font-size: 12.5px; color: ${C.muted}; margin-top: 6px;">Use this code or Order #${orderNumber} to track live status.</div>
      </div>
    ` : ''}

    <div class="surface-box">
      <span class="eyebrow">Order Summary</span>
      ${renderItemsTable(items)}
      <table width="100%" border="0" cellpadding="0" cellspacing="0" style="margin-top: 12px; border-collapse: collapse;">
        <tr>
          <td style="padding-top: 12px; border-top: 1.5px solid ${C.espresso}; font-size: 14.5px; font-weight: 700; color: ${C.espresso};">Total</td>
          <td align="right" style="padding-top: 12px; border-top: 1.5px solid ${C.espresso}; font-size: 17px; font-weight: 700; color: ${C.espresso};">KES ${Number(total).toLocaleString()}</td>
        </tr>
      </table>
    </div>

    <div style="margin: 26px 0 6px;">
      <a href="${FRONTEND_URL}/track-order/${orderNumber || orderId}" class="cta-btn">Track your order</a>
    </div>
  `;
  return getBaseTemplate(`Order Confirmed #${orderNumber} - Rerendet Coffee`, content, { logoUrl });
};

// ── 5. ORDER STATUS UPDATE EMAIL ─────────────────────────────────────────────
export const getOrderStatusEmail = (name, orderNumber, status, trackingNumber, message, logoUrl, orderId = null) => {
  let statusTitle = 'Order update';
  if (status === 'roasting') statusTitle = 'Your coffee is roasting';
  else if (status === 'packed') statusTitle = 'Your order is packed';
  else if (status === 'shipped' || status === 'out_for_delivery') statusTitle = 'Out for delivery';
  else if (status === 'delivered') statusTitle = 'Order delivered';
  else if (status === 'cancelled') statusTitle = 'Order cancelled';

  const content = `
    <h1 class="hero-title">${statusTitle}</h1>
    <p class="hero-subtitle">
      Hi ${name || 'there'}, here is the latest update on Order <strong>#${orderNumber}</strong>.
    </p>

    <div class="surface-box">
      <span class="eyebrow">Current Stage</span>
      <div style="font-size: 18px; font-weight: 700; color: ${C.espresso}; text-transform: capitalize;">${String(status || '').replace(/_/g, ' ')}</div>
      ${message ? `
        <p style="margin: 12px 0 0; padding-top: 12px; border-top: 1px solid ${C.borderLight}; font-size: 13.5px; color: ${C.ink}; line-height: 1.6;">
          ${message}
        </p>
      ` : ''}
      ${trackingNumber ? `
        <div style="margin-top: 14px; padding-top: 12px; border-top: 1px solid ${C.borderLight}; font-size: 13px; color: ${C.muted};">
          Tracking code: <strong style="font-family: monospace; color: ${C.espresso}; letter-spacing: 2px;">${trackingNumber}</strong>
        </div>
      ` : ''}
    </div>

    <div style="margin: 26px 0 6px;">
      <a href="${FRONTEND_URL}/track-order/${orderNumber || orderId}" class="cta-btn">View order status</a>
    </div>
  `;
  return getBaseTemplate(`${statusTitle} - #${orderNumber}`, content, { logoUrl });
};

// ── 6. NEWSLETTER WELCOME EMAIL ──────────────────────────────────────────────
export const getNewsletterWelcomeEmail = (logoUrl) => {
  const content = `
    <h1 class="hero-title">Karibu to Rerendet roasts.</h1>
    <p class="hero-subtitle">
      Thank you for subscribing. You will hear first about fresh micro-lot harvests, brewing guides, and seasonal releases from Bomet.
    </p>

    <div style="margin: 26px 0 6px;">
      <a href="${FRONTEND_URL}/#coffee-shop" class="cta-btn">Browse our coffee</a>
    </div>
  `;
  return getBaseTemplate('Welcome to Rerendet Coffee Updates', content, { logoUrl });
};

// ── 7. NEWSLETTER BROADCAST EMAIL ────────────────────────────────────────────
export const getNewsletterEmail = (title, bodyContent, logoUrl) => {
  const content = `
    <h1 class="hero-title">${title}</h1>
    <div style="margin: 18px 0 24px; color: ${C.ink}; line-height: 1.75; font-size: 14.5px;">
      ${bodyContent}
    </div>
    <div style="margin: 24px 0 6px;">
      <a href="${FRONTEND_URL}/#coffee-shop" class="cta-btn">Visit Rerendet Coffee</a>
    </div>
  `;
  return getBaseTemplate(title, content, { logoUrl });
};

// ── 8. SECURITY ALERT EMAIL ──────────────────────────────────────────────────
export const getSecurityAlertEmail = (name, action, logoUrl) => {
  const content = `
    <h1 class="hero-title">Security notice</h1>
    <p class="hero-subtitle">
      Hi ${name || 'there'}, this is a confirmation of a recent security event on your account.
    </p>

    <div style="background-color: ${C.dangerBg}; border: 1px solid ${C.dangerBorder}; border-left: 3px solid ${C.danger}; border-radius: 6px; padding: 16px 20px; margin: 20px 0;">
      <span class="eyebrow" style="color: ${C.danger};">Event</span>
      <div style="font-size: 15px; font-weight: 700; color: ${C.espresso};">${action}</div>
      <div style="font-size: 12.5px; color: ${C.muted}; margin-top: 4px;">${new Date().toLocaleString()}</div>
    </div>

    <p style="font-size: 13.5px; color: ${C.muted}; margin: 16px 0 22px; line-height: 1.6;">
      If you did not make this change, reset your password immediately or contact us at ${SUPPORT_EMAIL}.
    </p>

    <div>
      <a href="${FRONTEND_URL}/account" class="cta-btn">Review account security</a>
    </div>
  `;
  return getBaseTemplate('Security Notification - Rerendet Coffee', content, { logoUrl });
};

// ── 9. STORE MAINTENANCE & RESOLVED EMAILS ────────────────────────────────────
export const getMaintenanceEmail = (message, logoUrl) => {
  const content = `
    <h1 class="hero-title">Scheduled maintenance</h1>
    <p class="hero-subtitle">
      Our online store is briefly offline for scheduled updates.
    </p>

    <div class="surface-box">
      <p style="margin: 0; font-size: 14px; color: ${C.ink}; line-height: 1.65;">
        ${message || 'We are making improvements to the store and will be back online shortly.'}
      </p>
    </div>

    <p style="font-size: 13px; color: ${C.muted}; margin: 16px 0 0;">
      Thank you for your patience.
    </p>
  `;
  return getBaseTemplate('Maintenance Update - Rerendet Coffee', content, { logoUrl });
};

export const getMaintenanceResolvedEmail = (logoUrl) => {
  const content = `
    <h1 class="hero-title">We are back online</h1>
    <p class="hero-subtitle">
      Storefront updates are complete and ordering is open again.
    </p>

    <div style="margin: 24px 0 6px;">
      <a href="${FRONTEND_URL}" class="cta-btn">Return to shop</a>
    </div>
  `;
  return getBaseTemplate('We are Back Online - Rerendet Coffee', content, { logoUrl });
};

// ── 10. ACCOUNT DELETION REGRET EMAIL ─────────────────────────────────────────
export const getRegretEmail = (name, logoUrl) => {
  const content = `
    <h1 class="hero-title">Account deleted</h1>
    <p class="hero-subtitle">
      Hi ${name || 'there'}, your Rerendet Coffee account and personal data have been permanently deleted as requested.
    </p>

    <div class="surface-box">
      <p style="margin: 0; color: ${C.muted}; font-size: 14px; line-height: 1.65;">
        Whenever you would like fresh highland coffee from Bomet again, you are always welcome back.
      </p>
    </div>
  `;
  return getBaseTemplate('Account Deleted - Rerendet Coffee', content, { logoUrl });
};

// ── 11. ADMIN MISUSE ALERT (SUPER-ADMIN) ─────────────────────────────────────
export const getAdminMisuseAlert = ({ adminName, adminEmail, action, entityName, ipAddress, timestamp, details, logoUrl }) => {
  const content = `
    <h1 class="hero-title" style="color: ${C.danger};">Admin security alert</h1>
    <p class="hero-subtitle">
      A high-risk administrative action was recorded and requires review.
    </p>

    <div style="background-color: ${C.dangerBg}; border: 1px solid ${C.dangerBorder}; border-left: 3px solid ${C.danger}; border-radius: 6px; padding: 18px 20px; margin: 20px 0;">
      <table width="100%" border="0" cellpadding="0" cellspacing="0" style="border-collapse: collapse; font-size: 13px;">
        <tr><td style="padding: 5px 0; color: ${C.muted}; width: 34%;">Admin</td><td style="font-weight: 600; color: ${C.espresso};">${adminName} (${adminEmail})</td></tr>
        <tr><td style="padding: 5px 0; color: ${C.muted};">Action</td><td style="font-weight: 700; color: ${C.danger};">${action}</td></tr>
        <tr><td style="padding: 5px 0; color: ${C.muted};">Target</td><td style="color: ${C.espresso};">${entityName || '—'}</td></tr>
        <tr><td style="padding: 5px 0; color: ${C.muted};">IP Address</td><td style="font-family: monospace; color: ${C.espresso};">${ipAddress || 'Unknown'}</td></tr>
        <tr><td style="padding: 5px 0; color: ${C.muted};">Timestamp</td><td style="color: ${C.espresso};">${timestamp}</td></tr>
        ${details ? `<tr><td style="padding: 5px 0; color: ${C.muted}; vertical-align: top;">Details</td><td style="font-size: 12px; font-family: monospace; color: ${C.ink};">${JSON.stringify(details, null, 2)}</td></tr>` : ''}
      </table>
    </div>

    <div style="margin-top: 24px;">
      <a href="${ADMIN_PANEL_URL}/admin" class="cta-btn">Review admin logs</a>
    </div>
  `;
  return getBaseTemplate('Admin Security Alert - Rerendet', content, { logoUrl });
};

// ── 12. FRAUD RISK ALERT (SUPER-ADMIN) ───────────────────────────────────────
export const getFraudAlert = ({ userName, userEmail, userId, failureCount, totalAttempted, paymentMethods, timeWindow, logoUrl }) => {
  const content = `
    <h1 class="hero-title">Payment anomaly detected</h1>
    <p class="hero-subtitle">
      Automated monitoring flagged repeated failed payment attempts on a customer account.
    </p>

    <div style="background-color: ${C.warnBg}; border: 1px solid ${C.warnBorder}; border-left: 3px solid ${C.gold}; border-radius: 6px; padding: 18px 20px; margin: 20px 0;">
      <table width="100%" border="0" cellpadding="0" cellspacing="0" style="border-collapse: collapse; font-size: 13px;">
        <tr><td style="padding: 5px 0; color: ${C.muted}; width: 38%;">Customer</td><td style="font-weight: 600; color: ${C.espresso};">${userName}</td></tr>
        <tr><td style="padding: 5px 0; color: ${C.muted};">Email</td><td style="color: ${C.espresso};">${userEmail}</td></tr>
        <tr><td style="padding: 5px 0; color: ${C.muted};">User ID</td><td style="font-family: monospace; font-size: 12px; color: ${C.espresso};">${userId}</td></tr>
        <tr><td style="padding: 5px 0; color: ${C.muted};">Failed Attempts</td><td style="font-weight: 700; color: ${C.danger};">${failureCount} failures in ${timeWindow}</td></tr>
        <tr><td style="padding: 5px 0; color: ${C.muted};">Attempted Total</td><td style="font-weight: 600; color: ${C.espresso};">KES ${(totalAttempted || 0).toLocaleString()}</td></tr>
        <tr><td style="padding: 5px 0; color: ${C.muted};">Methods</td><td style="color: ${C.espresso};">${(paymentMethods || []).join(', ')}</td></tr>
      </table>
    </div>

    <div style="margin-top: 24px;">
      <a href="${ADMIN_PANEL_URL}/admin/users" class="cta-btn">Review customer account</a>
    </div>
  `;
  return getBaseTemplate('Fraud Risk Alert - Rerendet', content, { logoUrl });
};

// ── 16. ORDER AWAITING PAYMENT (MANUAL PAYBILL) ─────────────────────────────
export const getOrderAwaitingPaymentEmail = (name, orderNumber, items = [], total = 0, trackingNumber, logoUrl, orderId = null, paybillNumber = '516600', paybillAccount = '934558') => {
  const content = `
    <h1 class="hero-title">Order reserved</h1>
    <p class="hero-subtitle">
      Thank you, ${name || 'Valued Customer'}. Order <strong>#${orderNumber}</strong> is reserved for 24 hours. Complete your payment using the M-Pesa Paybill details below.
    </p>

    <div class="surface-box">
      <span class="eyebrow">M-Pesa Paybill Payment</span>
      <table width="100%" border="0" cellpadding="0" cellspacing="0" style="border-collapse: collapse; font-size: 13.5px;">
        <tr><td style="padding: 6px 0; color: ${C.muted}; width: 42%;">Paybill Number</td><td style="font-family: monospace; font-weight: 700; color: ${C.espresso}; font-size: 15px;">${paybillNumber}</td></tr>
        <tr><td style="padding: 6px 0; color: ${C.muted};">Account Number</td><td style="font-family: monospace; font-weight: 700; color: ${C.espresso}; font-size: 15px;">${paybillAccount}</td></tr>
        <tr><td style="padding: 6px 0; color: ${C.muted};">Order Reference</td><td style="font-family: monospace; font-weight: 600; color: ${C.espresso};">${orderNumber}</td></tr>
        <tr><td style="padding: 6px 0; color: ${C.muted};">Amount Due</td><td style="font-weight: 700; color: ${C.espresso}; font-size: 15px;">KES ${Number(total).toLocaleString()}</td></tr>
      </table>
    </div>

    ${trackingNumber ? `
      <div class="surface-box" style="text-align: center;">
        <span class="eyebrow">Tracking Code</span>
        <span style="font-family: monospace; font-size: 24px; font-weight: 700; color: ${C.espresso}; letter-spacing: 4px;">${trackingNumber}</span>
      </div>
    ` : ''}

    <div class="surface-box">
      <span class="eyebrow">Order Summary</span>
      ${renderItemsTable(items)}
      <table width="100%" border="0" cellpadding="0" cellspacing="0" style="margin-top: 12px; border-collapse: collapse;">
        <tr>
          <td style="padding-top: 12px; border-top: 1.5px solid ${C.espresso}; font-size: 14.5px; font-weight: 700; color: ${C.espresso};">Total Due</td>
          <td align="right" style="padding-top: 12px; border-top: 1.5px solid ${C.espresso}; font-size: 17px; font-weight: 700; color: ${C.espresso};">KES ${Number(total).toLocaleString()}</td>
        </tr>
      </table>
    </div>

    <div style="margin: 26px 0 6px;">
      <a href="${FRONTEND_URL}/track-order/${orderNumber || orderId}" class="cta-btn">Submit M-Pesa code or track order</a>
    </div>
  `;
  return getBaseTemplate(`Order Reserved #${orderNumber} - Rerendet Coffee`, content, { logoUrl });
};

// ── 17. ORDER EXPIRED NOTIFICATION ──────────────────────────────────────────
export const getOrderExpiredEmail = (name, orderNumber, logoUrl) => {
  const content = `
    <h1 class="hero-title">Order #${orderNumber} expired</h1>
    <p class="hero-subtitle">
      Hi ${name || 'Valued Customer'}, Order <strong>#${orderNumber}</strong> was not paid within the 24-hour reservation window and has expired.
    </p>

    <div class="surface-box">
      <p style="margin: 0; font-size: 14px; color: ${C.muted}; line-height: 1.65;">
        Reserved items have been returned to our roastery stock. You are welcome to place a new order anytime.
      </p>
    </div>

    <div style="margin: 24px 0 6px;">
      <a href="${FRONTEND_URL}/#coffee-shop" class="cta-btn">Browse coffee shop</a>
    </div>
  `;
  return getBaseTemplate(`Order #${orderNumber} Has Expired - Rerendet Coffee`, content, { logoUrl });
};

// ── 18. CUSTOMER PAYMENT REPORT RECEIVED (AWAITING VERIFICATION) ────────────
export const getPaymentReportReceivedCustomerEmail = (name, orderNumber, mpesaCode, logoUrl, orderId = null) => {
  const content = `
    <h1 class="hero-title">Payment code received</h1>
    <p class="hero-subtitle">
      Thank you, ${name || 'Valued Customer'}. We have logged your M-Pesa code for Order <strong>#${orderNumber}</strong> and are verifying it against our statement.
    </p>

    <div class="surface-box" style="text-align: center;">
      <span class="eyebrow">Submitted M-Pesa Code</span>
      <div style="font-size: 22px; font-weight: 700; color: ${C.espresso}; letter-spacing: 2px; font-family: monospace;">${mpesaCode || 'Logged'}</div>
      <div style="font-size: 13px; color: ${C.muted}; margin-top: 8px;">Status: Awaiting verification</div>
    </div>

    <div style="margin: 24px 0 6px;">
      <a href="${FRONTEND_URL}/track-order/${orderNumber || orderId}" class="cta-btn">Check order status</a>
    </div>
  `;
  return getBaseTemplate(`Order #${orderNumber} — Payment Code Received`, content, { logoUrl });
};

// ── 19. PAYMENT CONFIRMED WITH RECEIPT & FULL ORDER SUMMARY ──────────────────
export const getPaymentConfirmedWithReceiptEmail = (
  name,
  orderNumber,
  receiptNumber,
  total,
  logoUrl,
  orderId = null,
  trackingNumber = null,
  items = [],
  shippingCost = 0,
  subtotal = 0,
  discount = 0,
  mpesaCode = null
) => {
  const content = `
    <h1 class="hero-title">Payment confirmed</h1>
    <p class="hero-subtitle">
      Hi ${name || 'Valued Customer'}, your payment of <strong>KES ${Number(total).toLocaleString()}</strong> for Order <strong>#${orderNumber}</strong> has been verified. Your official PDF receipt is attached.
    </p>

    <div class="surface-box">
      <table width="100%" border="0" cellpadding="0" cellspacing="0" style="border-collapse: collapse; font-size: 13.5px;">
        <tr>
          <td style="padding: 5px 0; color: ${C.muted}; width: 42%;">Order Number</td>
          <td align="right" style="font-family: monospace; font-weight: 700; color: ${C.espresso};">#${orderNumber}</td>
        </tr>
        <tr>
          <td style="padding: 5px 0; color: ${C.muted};">Receipt Number</td>
          <td align="right" style="font-family: monospace; font-weight: 600; color: ${C.espresso};">${receiptNumber}</td>
        </tr>
        ${mpesaCode && mpesaCode !== receiptNumber ? `
          <tr>
            <td style="padding: 5px 0; color: ${C.muted};">M-Pesa Reference</td>
            <td align="right" style="font-family: monospace; font-weight: 600; color: ${C.espresso};">${mpesaCode}</td>
          </tr>
        ` : ''}
        ${trackingNumber ? `
          <tr>
            <td style="padding: 5px 0; color: ${C.muted};">Tracking Code</td>
            <td align="right" style="font-family: monospace; font-weight: 700; color: ${C.espresso}; letter-spacing: 2px;">${trackingNumber}</td>
          </tr>
        ` : ''}
      </table>
    </div>

    <div class="surface-box">
      <span class="eyebrow">Order Summary</span>
      ${renderItemsTable(items)}
      <table width="100%" border="0" cellpadding="0" cellspacing="0" style="margin-top: 10px; border-collapse: collapse; font-size: 13.5px;">
        ${subtotal > 0 ? `
          <tr>
            <td style="padding: 5px 0; color: ${C.muted};">Subtotal</td>
            <td align="right" style="color: ${C.ink};">KES ${Number(subtotal).toLocaleString()}</td>
          </tr>
        ` : ''}
        ${discount > 0 ? `
          <tr>
            <td style="padding: 5px 0; color: ${C.muted};">Discount</td>
            <td align="right" style="color: ${C.ink};">&minus; KES ${Number(discount).toLocaleString()}</td>
          </tr>
        ` : ''}
        <tr>
          <td style="padding: 5px 0; color: ${C.muted};">Delivery</td>
          <td align="right" style="color: ${C.ink};">${shippingCost > 0 ? `KES ${Number(shippingCost).toLocaleString()}` : 'Free'}</td>
        </tr>
        <tr>
          <td style="padding: 12px 0 0; border-top: 1.5px solid ${C.espresso}; font-size: 14.5px; font-weight: 700; color: ${C.espresso};">Total Paid</td>
          <td align="right" style="padding: 12px 0 0; border-top: 1.5px solid ${C.espresso}; font-size: 17px; font-weight: 700; color: ${C.espresso};">KES ${Number(total).toLocaleString()}</td>
        </tr>
      </table>
    </div>

    <div style="margin: 26px 0 6px;">
      <a href="${FRONTEND_URL}/track-order/${orderNumber || orderId}" class="cta-btn">Track order live</a>
    </div>
  `;
  return getBaseTemplate(`Payment Verified - Order #${orderNumber} - Rerendet Coffee`, content, { logoUrl });
};

// ── 20. PARTIAL PAYMENT RECEIVED EMAIL ──────────────────────────────────────
export const getPartialPaymentReceivedCustomerEmail = (
  nameOrOptions,
  orderNumber,
  transIdOrAmount,
  amountOrOutstanding,
  outstandingOrReceipt,
  logoUrl,
  orderId = null
) => {
  const isObject = typeof nameOrOptions === 'object' && nameOrOptions !== null;
  const name = isObject ? nameOrOptions.name : nameOrOptions;
  const ordNum = isObject ? nameOrOptions.orderNumber : orderNumber;
  const logo = isObject ? nameOrOptions.logoUrl : logoUrl;
  const ordId = isObject ? nameOrOptions.orderId : orderId;
  const amountReceived = isObject
    ? nameOrOptions.amountReceived
    : (typeof transIdOrAmount === 'number' ? transIdOrAmount : (Number(amountOrOutstanding) || 0));
  const outstandingBalance = isObject
    ? nameOrOptions.outstandingBalance
    : (typeof transIdOrAmount === 'number' ? amountOrOutstanding : (Number(outstandingOrReceipt) || 0));
  const code = isObject ? nameOrOptions.transId : (typeof transIdOrAmount === 'string' ? transIdOrAmount : '');

  const content = `
    <h1 class="hero-title">Partial payment received</h1>
    <p class="hero-subtitle">
      Hi ${name || 'Valued Customer'}, we have verified your payment of <strong>KES ${Number(amountReceived).toLocaleString()}</strong> for Order <strong>#${ordNum}</strong>${code ? ` (Ref: ${code})` : ''}.
    </p>

    <div class="surface-box">
      <table width="100%" border="0" cellpadding="0" cellspacing="0" style="border-collapse: collapse; font-size: 14px;">
        <tr>
          <td style="padding: 6px 0; color: ${C.muted};">Amount Received</td>
          <td align="right" style="font-weight: 700; color: ${C.espresso};">KES ${Number(amountReceived).toLocaleString()}</td>
        </tr>
        <tr>
          <td style="padding: 10px 0 6px; border-top: 1px solid ${C.borderLight}; font-weight: 700; color: ${C.espresso};">Remaining Balance</td>
          <td align="right" style="padding: 10px 0 6px; border-top: 1px solid ${C.borderLight}; font-weight: 700; color: ${C.danger}; font-size: 16px;">KES ${Number(outstandingBalance).toLocaleString()}</td>
        </tr>
      </table>

      <p style="margin: 14px 0 0; padding-top: 12px; border-top: 1px solid ${C.borderLight}; font-size: 13px; color: ${C.muted}; line-height: 1.6;">
        Your order is reserved for 24 hours. Complete the balance via DTB Paybill <strong>516600</strong>, Account <strong>934558</strong> (Ref: <strong>${ordNum}</strong>) to begin roasting.
      </p>
    </div>

    <div style="margin: 24px 0 6px;">
      <a href="${FRONTEND_URL}/track-order/${ordId || ordNum}" class="cta-btn">Complete remaining payment</a>
    </div>
  `;
  return getBaseTemplate(`Partial Payment Received - Order #${ordNum} - Rerendet Coffee`, content, { logoUrl: logo });
};

// ── 20B. PAYMENT REFUNDED EMAIL ─────────────────────────────────────────────
export const getOrderRefundedEmail = ({
  name,
  orderNumber,
  refundAmount,
  reason,
  logoUrl
}) => {
  const content = `
    <h1 class="hero-title">Refund processed</h1>
    <p class="hero-subtitle">
      Hi ${name || 'Valued Customer'}, a refund of <strong>KES ${Number(refundAmount).toLocaleString()}</strong> has been issued for Order <strong>#${orderNumber}</strong>.
    </p>

    <div class="surface-box">
      <table width="100%" border="0" cellpadding="0" cellspacing="0" style="border-collapse: collapse; font-size: 13.5px;">
        <tr>
          <td style="padding: 5px 0; color: ${C.muted};">Refund Amount</td>
          <td align="right" style="font-weight: 700; color: ${C.espresso}; font-size: 16px;">KES ${Number(refundAmount).toLocaleString()}</td>
        </tr>
        <tr>
          <td style="padding: 8px 0 0; color: ${C.muted};">Reason</td>
          <td align="right" style="color: ${C.ink};">${reason || 'Order refund'}</td>
        </tr>
      </table>
    </div>

    <p style="font-size: 13px; color: ${C.muted}; margin: 16px 0 0; line-height: 1.6;">
      Your order has been cancelled and funds will reflect in your original payment channel shortly.
    </p>
  `;
  return getBaseTemplate(`Refund Processed - Order #${orderNumber} - Rerendet Coffee`, content, { logoUrl });
};

// ── 21. PAYMENT CODE REJECTED (ATTEMPTS REMAINING) ───────────────────────────
export const getPaymentCodeRejectedCustomerEmail = ({
  name,
  orderNumber,
  rejectedCode,
  reason,
  attemptsRemaining,
  logoUrl
}) => {
  const content = `
    <h1 class="hero-title">Payment code not verified</h1>
    <p class="hero-subtitle">
      Hi ${name || 'Valued Customer'}, we could not verify the M-Pesa transaction code submitted for Order <strong>#${orderNumber}</strong>.
    </p>

    <div class="surface-box">
      <span class="eyebrow">Unverified Code</span>
      <div style="font-size: 19px; font-weight: 700; color: ${C.espresso}; letter-spacing: 2px; font-family: monospace; margin-bottom: 10px;">${rejectedCode || '—'}</div>
      <p style="font-size: 13.5px; color: ${C.ink}; margin: 0 0 10px; line-height: 1.6;">
        ${reason || 'Transaction code not found on our DTB Paybill statement. Please check your M-Pesa SMS for typos.'}
      </p>
      <div style="font-size: 12.5px; color: ${C.warnText}; font-weight: 600;">
        ${attemptsRemaining} ${attemptsRemaining === 1 ? 'attempt' : 'attempts'} remaining
      </div>
    </div>

    <div style="margin: 24px 0 6px;">
      <a href="${FRONTEND_URL}/track-order/${orderNumber}" class="cta-btn">Submit correct code</a>
    </div>
  `;
  return getBaseTemplate(`Action Required — Order #${orderNumber} Payment Code Not Verified`, content, { logoUrl });
};

// ── 22. ORDER CANCELLED AFTER MAX INVALID CODE ATTEMPTS ──────────────────────
export const getPaymentCodeMaxAttemptsCancelledEmail = ({
  name,
  orderNumber,
  rejectedCode,
  reason,
  logoUrl
}) => {
  const content = `
    <h1 class="hero-title">Order #${orderNumber} cancelled</h1>
    <p class="hero-subtitle">
      Hi ${name || 'Valued Customer'}, Order <strong>#${orderNumber}</strong> has been cancelled after 3 unverified M-Pesa code attempts.
    </p>

    <div class="surface-box">
      ${rejectedCode ? `<div style="margin: 0 0 8px; font-size: 13px; color: ${C.muted};">Last submitted code: <strong style="font-family: monospace; color: ${C.espresso};">${rejectedCode}</strong></div>` : ''}
      <p style="margin: 0; font-size: 13.5px; color: ${C.ink}; line-height: 1.6;">
        ${reason || 'We could not verify the payment against our bank statement, and reserved items have been released.'}
      </p>
    </div>

    <div style="margin: 24px 0 6px;">
      <a href="${FRONTEND_URL}/#coffee-shop" class="cta-btn">Place a new order</a>
    </div>
  `;
  return getBaseTemplate(`Order #${orderNumber} Cancelled - Rerendet Coffee`, content, { logoUrl });
};
