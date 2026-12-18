// utils/unsubscribeToken.js
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import Subscriber from '../models/Subscriber.js';
import User from '../models/User.js';

const getUnsubscribeSecret = () =>
  `${process.env.JWT_SECRET || 'rerendet_unsubscribe_fallback_secret'}_unsubscribe`;

export const normalizeEmail = (email) =>
  String(email || '').trim().toLowerCase();

export const createUnsubscribeToken = ({ email, campaignId = null, category = 'marketing' }) => {
  const normalized = normalizeEmail(email);
  if (!normalized) throw new Error('Email is required to create unsubscribe token');

  const payload = {
    type: 'email_unsubscribe',
    email: normalized,
    category: category || 'marketing'
  };
  if (campaignId) {
    payload.campaignId = String(campaignId);
  }

  return jwt.sign(payload, getUnsubscribeSecret(), { expiresIn: '365d' });
};

export const verifyUnsubscribeToken = (token) => {
  if (!token || typeof token !== 'string') return null;
  try {
    const decoded = jwt.verify(token.trim(), getUnsubscribeSecret());
    if (decoded?.type !== 'email_unsubscribe' || !decoded?.email) {
      return null;
    }
    return {
      email: normalizeEmail(decoded.email),
      category: decoded.category || 'marketing',
      campaignId: decoded.campaignId || null
    };
  } catch {
    return null;
  }
};

export const maskEmail = (email) => {
  const normalized = normalizeEmail(email);
  const [local, domain] = normalized.split('@');
  if (!local || !domain) return normalized;
  if (local.length <= 2) return `${local[0]}***@${domain}`;
  return `${local.slice(0, 2)}***${local.slice(-1)}@${domain}`;
};

export const getPublicFrontendUrl = () => {
  const raw = process.env.FRONTEND_URL || process.env.CLIENT_URL || '';
  const isProd = process.env.NODE_ENV === 'production' || Boolean(process.env.VERCEL);
  if (!raw || (isProd && (raw.includes('localhost') || raw.includes('127.0.0.1')))) {
    return 'https://rerendetcoffee.com';
  }
  return raw.replace(/\/+$/, '');
};

export const getPublicApiUrl = () => {
  const raw = process.env.BACKEND_URL || process.env.API_URL || '';
  if (raw) return raw.replace(/\/+$/, '');
  return getPublicFrontendUrl();
};

export const buildUnsubscribeLinks = ({ email, campaignId = null, category = 'marketing' }) => {
  const token = createUnsubscribeToken({ email, campaignId, category });
  const encoded = encodeURIComponent(token);
  const frontendBase = getPublicFrontendUrl();
  const apiBase = getPublicApiUrl();
  return {
    token,
    pageUrl: `${frontendBase}/unsubscribe?token=${encoded}`,
    oneClickUrl: `${apiBase}/api/newsletter/one-click-unsubscribe?token=${encoded}`
  };
};

export const isEmailUnsubscribed = async (email) => {
  const normalized = normalizeEmail(email);
  if (!normalized || !mongoose.connection || mongoose.connection.readyState !== 1) {
    return false;
  }

  try {
    const [subscriber, user] = await Promise.all([
      Subscriber.findOne({ email: normalized }).select('isSubscribed').lean(),
      User.findOne({ email: normalized }).select('marketingOptOut').lean()
    ]);

    if (subscriber && subscriber.isSubscribed === false) return true;
    if (user && user.marketingOptOut === true) return true;
    return false;
  } catch (err) {
    console.warn('⚠️ Unsubscribe lookup failed (allowing send):', err.message);
    return false;
  }
};

export const injectUnsubscribeFooter = (html, { unsubscribeUrl, unsubscribeText = 'Unsubscribe' }) => {
  if (!html || typeof html !== 'string' || !unsubscribeUrl) return html;
  if (html.includes('data-rerendet-unsubscribe="true"')) return html;

  const safeLabel = String(unsubscribeText || 'Unsubscribe')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  const footerBlock = `
<div data-rerendet-unsubscribe="true" style="max-width: 600px; margin: 16px auto 24px; padding: 14px 20px; text-align: center; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; font-size: 12px; line-height: 1.6; color: #78716c;">
  <p style="margin: 0 0 6px;">You received this promotional email from Rerendet Coffee.</p>
  <p style="margin: 0;">
    <a href="${unsubscribeUrl}" style="color: #8b5a2b; text-decoration: underline; font-weight: 600;">${safeLabel}</a>
    &nbsp;from marketing &amp; promotional emails.
  </p>
</div>`;

  if (/<\/body>/i.test(html)) {
    return html.replace(/<\/body>/i, `${footerBlock}\n</body>`);
  }
  return `${html}\n${footerBlock}`;
};
