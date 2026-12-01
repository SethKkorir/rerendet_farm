// services/smsService.js
import { formatMpesaPhoneNumber } from '../utils/mpesaUtils.js';

const maskPhone = (phone = '') => {
  const str = String(phone || '');
  if (str.length < 7) return '***';
  return `${str.slice(0, 5)}***${str.slice(-3)}`;
};

class MockSmsProvider {
  constructor() {
    this.sentMessages = [];
  }

  async send({ to, message }) {
    const normalized = formatMpesaPhoneNumber(String(to));
    const entry = {
      provider: 'mock',
      to: normalized,
      maskedTo: maskPhone(normalized),
      message,
      messageId: `mock-sms-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      sentAt: new Date().toISOString()
    };
    this.sentMessages.push(entry);
    console.log(`📱 [MockSMS] Sent to ${entry.maskedTo}: "${message}"`);
    return {
      success: true,
      provider: 'mock',
      messageId: entry.messageId
    };
  }
}

class AfricasTalkingSmsProvider {
  constructor({ apiKey, username, senderId }) {
    this.apiKey = apiKey;
    this.username = username;
    this.senderId = senderId;
  }

  async send({ to, message }) {
    const normalized = formatMpesaPhoneNumber(String(to));
    const recipient = `+${normalized}`;
    const isSandbox = String(this.username || '').toLowerCase() === 'sandbox';
    const endpoint = isSandbox
      ? 'https://api.sandbox.africastalking.com/version1/messaging'
      : 'https://api.africastalking.com/version1/messaging';

    const params = new URLSearchParams();
    params.set('username', this.username);
    params.set('to', recipient);
    params.set('message', message);
    if (this.senderId) {
      params.set('from', this.senderId);
    }

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
        apiKey: this.apiKey
      },
      body: params.toString()
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Africa's Talking SMS error (${res.status}): ${errText}`);
    }

    const data = await res.json();
    const firstRecipient = data?.SMSMessageData?.Recipients?.[0];
    return {
      success: true,
      provider: 'africastalking',
      messageId: firstRecipient?.messageId || null,
      status: firstRecipient?.status || 'Sent'
    };
  }
}

export const mockSmsProvider = new MockSmsProvider();

export const getSmsProvider = (config = process.env) => {
  const providerType = String(config.SMS_PROVIDER || '').toLowerCase();
  const apiKey = config.AFRICASTALKING_API_KEY || config.AT_API_KEY;
  const username = config.AFRICASTALKING_USERNAME || config.AT_USERNAME;
  const senderId = config.AFRICASTALKING_SENDER_ID || config.AT_SENDER_ID || '';

  if ((providerType === 'africastalking' || (apiKey && username)) && providerType !== 'mock') {
    return new AfricasTalkingSmsProvider({ apiKey, username, senderId });
  }
  return mockSmsProvider;
};

export const buildOrderReceiptSmsText = ({
  orderNumber,
  total,
  trackingUrl
}) => {
  const baseUrl = (process.env.FRONTEND_URL || 'https://rerendet-farm.vercel.app').replace(/\/+$/, '');
  const fullLink = String(trackingUrl || '').startsWith('http')
    ? trackingUrl
    : `${baseUrl}${trackingUrl || `/track-order/${orderNumber}`}`;

  return `Rerendet Farm: Payment of KES ${Math.round(Number(total) || 0).toLocaleString()} received for Order #${orderNumber}. Track your coffee: ${fullLink}`;
};

export const sendReceiptSms = async ({ to, orderNumber, total, trackingUrl, provider }) => {
  const activeProvider = provider || getSmsProvider();
  const message = buildOrderReceiptSmsText({ orderNumber, total, trackingUrl });
  return activeProvider.send({ to, message });
};

export default {
  getSmsProvider,
  mockSmsProvider,
  buildOrderReceiptSmsText,
  sendReceiptSms
};
