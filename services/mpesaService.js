import axios from 'axios';
import { formatMpesaPhoneNumber } from '../utils/mpesaUtils.js';

const cleanEnv = (val) => {
  if (typeof val !== 'string') return '';
  return val.trim().replace(/^["']+|["']+$/g, '').trim();
};

const resolveMpesaEnvironment = () => {
  const raw = cleanEnv(process.env.MPESA_ENVIRONMENT || process.env.MPESA_ENV).toLowerCase();
  if (raw === 'production' || raw === 'prod' || raw === 'live') return 'production';
  if (raw === 'sandbox' || raw === 'test' || raw === 'dev') return 'sandbox';
  return '';
};

const resolveMpesaCallbackUrl = () => {
  const explicit = cleanEnv(process.env.MPESA_CALLBACK_URL || process.env.MPESA_CALLBACK);
  if (explicit) return explicit;
  const prodHost = cleanEnv(process.env.VERCEL_PROJECT_PRODUCTION_URL || process.env.VERCEL_URL);
  if (prodHost) {
    const base = prodHost.startsWith('http') ? prodHost : `https://${prodHost}`;
    return `${base.replace(/\/+$/, '')}/api/webhooks/mpesa`;
  }
  const fallbackBase = cleanEnv(process.env.BASE_URL || process.env.FRONTEND_URL);
  if (fallbackBase && /^https?:\/\//i.test(fallbackBase)) {
    return `${fallbackBase.replace(/\/+$/, '')}/api/webhooks/mpesa`;
  }
  return '';
};

const getMpesaConfig = () => ({
  consumerKey: cleanEnv(process.env.MPESA_CONSUMER_KEY),
  consumerSecret: cleanEnv(process.env.MPESA_CONSUMER_SECRET),
  shortCode: cleanEnv(process.env.MPESA_SHORTCODE || process.env.MPESA_BUSINESS_SHORTCODE || process.env.MPESA_PAYBILL),
  tillNumber: cleanEnv(process.env.MPESA_TILL_NUMBER),
  storeNumber: cleanEnv(process.env.MPESA_STORE_NUMBER),
  passkey: cleanEnv(process.env.MPESA_PASSKEY),
  environment: resolveMpesaEnvironment(),
  callbackUrl: resolveMpesaCallbackUrl(),
  businessDisplayName: cleanEnv(process.env.MPESA_BUSINESS_DISPLAY_NAME) || 'Rerendet Farm'
});

export const getMpesaBusinessDisplayName = () => (
  cleanEnv(process.env.MPESA_BUSINESS_DISPLAY_NAME) || 'Rerendet Farm'
);

export const getMpesaConfiguration = () => {
  const config = getMpesaConfig();
  const missing = [];

  if (!config.consumerKey) missing.push('MPESA_CONSUMER_KEY');
  if (!config.consumerSecret) missing.push('MPESA_CONSUMER_SECRET');
  if (!config.passkey) missing.push('MPESA_PASSKEY');
  if (!config.environment || !['sandbox', 'production'].includes(config.environment)) {
    missing.push('MPESA_ENVIRONMENT (sandbox or production)');
  }
  if (!config.callbackUrl) {
    missing.push('MPESA_CALLBACK_URL');
  } else {
    try {
      const callbackUrl = new URL(config.callbackUrl);
      if (config.environment === 'production' && callbackUrl.protocol !== 'https:') {
        missing.push('MPESA_CALLBACK_URL (must use HTTPS in production)');
      }
    } catch {
      missing.push('MPESA_CALLBACK_URL (must be a valid absolute URL)');
    }
  }

  if (config.tillNumber) {
    if (!config.storeNumber && !config.shortCode) {
      missing.push('MPESA_STORE_NUMBER or MPESA_SHORTCODE for Buy Goods STK');
    }
  } else if (!config.shortCode) {
    missing.push('MPESA_SHORTCODE');
  }

  return {
    configured: missing.length === 0,
    missing,
    environment: config.environment || null,
    businessDisplayName: config.businessDisplayName
  };
};

export const isDarajaSubscriberLockedError = (safaricomCode, errorMessage = '') => {
  const codeStr = String(safaricomCode || '').trim();
  const msgStr = String(errorMessage || '').toLowerCase();
  if (codeStr === '500.001.1001') return true;
  if (
    msgStr.includes('subscriber is locked') ||
    msgStr.includes('transaction is already in process') ||
    msgStr.includes('similar transaction is in progress') ||
    msgStr.includes('current subscriber is locked')
  ) {
    return true;
  }
  return false;
};

const assertMpesaConfig = () => {
  const config = getMpesaConfig();
  const status = getMpesaConfiguration();
  if (!status.configured) {
    const error = new Error(`M-Pesa is not configured: ${status.missing.join(', ')}`);
    error.code = 'MPESA_CONFIGURATION_ERROR';
    throw error;
  }
  return config;
};

const getMpesaBaseUrl = (environment) => (
  environment === 'production'
    ? 'https://api.safaricom.co.ke'
    : 'https://sandbox.safaricom.co.ke'
);

let cachedToken = null;
let tokenExpiryTime = 0;
let cachedTokenEnvironment = null;

const getMpesaTimestamp = (date = new Date()) => {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Nairobi',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${values.year}${values.month}${values.day}${values.hour}${values.minute}${values.second}`;
};

/**
 * Generates and briefly caches a Daraja access token.
 */
export const getMpesaAccessToken = async () => {
  const config = assertMpesaConfig();
  const currentTime = Date.now();

  if (
    cachedToken &&
    cachedTokenEnvironment === config.environment &&
    tokenExpiryTime > currentTime + 60_000
  ) {
    return cachedToken;
  }

  const auth = Buffer.from(`${config.consumerKey}:${config.consumerSecret}`).toString('base64');
  const baseUrl = getMpesaBaseUrl(config.environment);

  try {
    const response = await axios.get(
      `${baseUrl}/oauth/v1/generate?grant_type=client_credentials`,
      {
        headers: {
          Authorization: `Basic ${auth}`,
          Accept: 'application/json'
        },
        timeout: 10_000
      }
    );

    if (typeof response.data?.access_token !== 'string' || !response.data.access_token) {
      throw new Error('Daraja returned an invalid access token response.');
    }

    const expiresInSeconds = Number.parseInt(response.data.expires_in, 10) || 3599;
    cachedToken = response.data.access_token;
    tokenExpiryTime = Date.now() + expiresInSeconds * 1000;
    cachedTokenEnvironment = config.environment;
    return cachedToken;
  } catch (error) {
    if (error.code === 'MPESA_CONFIGURATION_ERROR') throw error;
    console.error('M-Pesa access token request failed:', error.response?.status || error.code || error.message);
    const tokenError = new Error('Could not authenticate with the M-Pesa gateway.');
    tokenError.code = 'MPESA_TOKEN_ERROR';
    tokenError.isOutcomeUnknown = false;
    throw tokenError;
  }
};

const getBusinessDetails = (config) => {
  const isBuyGoods = Boolean(config.tillNumber);
  const businessShortCode = isBuyGoods
    ? (config.storeNumber || config.shortCode || config.tillNumber)
    : config.shortCode;

  return {
    isBuyGoods,
    businessShortCode,
    partyB: isBuyGoods ? config.tillNumber : config.shortCode,
    transactionType: isBuyGoods ? 'CustomerBuyGoodsOnline' : 'CustomerPayBillOnline'
  };
};

const getPassword = (businessShortCode, passkey, timestamp) => (
  Buffer.from(`${businessShortCode}${passkey}${timestamp}`).toString('base64')
);

/**
 * Initiates an M-Pesa STK Push (Lipa Na M-Pesa Online).
 */
export const initiateMpesaStkPushService = async (phone, amount, orderNumber) => {
  const config = assertMpesaConfig();
  const formattedPhone = formatMpesaPhoneNumber(phone);
  const roundedAmount = Math.round(Number(amount));

  if (!Number.isSafeInteger(roundedAmount) || roundedAmount < 1) {
    throw new Error('M-Pesa payment amount must be a positive whole number of Kenyan shillings.');
  }

  const { isBuyGoods, businessShortCode, partyB, transactionType } = getBusinessDetails(config);
  const timestamp = getMpesaTimestamp();
  const token = await getMpesaAccessToken();
  const accountReference = String(orderNumber).replace(/[^a-zA-Z0-9]/g, '').slice(0, 12);

  const requestBody = {
    BusinessShortCode: businessShortCode,
    Password: getPassword(businessShortCode, config.passkey, timestamp),
    Timestamp: timestamp,
    TransactionType: transactionType,
    Amount: roundedAmount,
    PartyA: formattedPhone,
    PartyB: partyB,
    PhoneNumber: formattedPhone,
    CallBackURL: config.callbackUrl,
    AccountReference: accountReference,
    TransactionDesc: `Payment ${String(orderNumber).slice(0, 20)}`
  };

  try {
    const response = await axios.post(
      `${getMpesaBaseUrl(config.environment)}/mpesa/stkpush/v1/processrequest`,
      requestBody,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        timeout: 20_000
      }
    );

    const checkoutRequestId = response.data?.CheckoutRequestID;
    const merchantRequestId = response.data?.MerchantRequestID;
    if (
      String(response.data?.ResponseCode) !== '0' ||
      typeof checkoutRequestId !== 'string' ||
      !checkoutRequestId ||
      typeof merchantRequestId !== 'string' ||
      !merchantRequestId
    ) {
      const error = new Error('M-Pesa did not return valid payment request identifiers.');
      error.code = 'MPESA_INVALID_INITIATION_RESPONSE';
      error.isOutcomeUnknown = true;
      error.providerResponse = response.data;
      throw error;
    }

    return response.data;
  } catch (error) {
    if (error.code === 'MPESA_CONFIGURATION_ERROR') throw error;
    if (error.code === 'MPESA_INVALID_INITIATION_RESPONSE') throw error;

    const safaricomData = error.response?.data;
    const safaricomCode = safaricomData?.errorCode || safaricomData?.ResponseCode || null;
    const safaricomMessage = safaricomData?.errorMessage || safaricomData?.ResponseDescription || '';
    const isPhoneBusy = isDarajaSubscriberLockedError(safaricomCode, safaricomMessage);
    const isGatewayBusy = String(safaricomCode) === '500.003.02';
    const isOutcomeUnknown = isPhoneBusy || isGatewayBusy
      ? false
      : (!error.response || Number(error.response.status) >= 500);

    console.error(
      'M-Pesa STK request failed:',
      error.response?.status || error.code || error.message
    );

    const stkError = new Error(
      isPhoneBusy
        ? 'Your phone has another M-Pesa request in progress. Finish or cancel it, then tap Try again.'
        : (safaricomData?.errorMessage || 'M-Pesa could not confirm the STK request.')
    );
    stkError.code = isPhoneBusy ? 'PHONE_BUSY' : 'MPESA_STK_REQUEST_ERROR';
    stkError.safaricomCode = safaricomCode;
    stkError.isPhoneBusy = isPhoneBusy;
    stkError.retryAfterSeconds = isPhoneBusy ? 30 : undefined;
    stkError.isGatewayBusy = isGatewayBusy;
    stkError.isOutcomeUnknown = isOutcomeUnknown;
    stkError.providerResponse = safaricomData || null;
    throw stkError;
  }
};

/**
 * Queries the status of an existing STK Push. A successful query without
 * callback metadata is not sufficient to issue a receipt or settle an order.
 */
export const queryMpesaStkStatusService = async (checkoutRequestId) => {
  if (typeof checkoutRequestId !== 'string' || !checkoutRequestId.trim()) {
    throw new Error('A valid M-Pesa CheckoutRequestID is required.');
  }

  const config = assertMpesaConfig();
  const { businessShortCode } = getBusinessDetails(config);
  const timestamp = getMpesaTimestamp();
  const token = await getMpesaAccessToken();
  const requestBody = {
    BusinessShortCode: businessShortCode,
    Password: getPassword(businessShortCode, config.passkey, timestamp),
    Timestamp: timestamp,
    CheckoutRequestID: checkoutRequestId.trim()
  };

  try {
    const response = await axios.post(
      `${getMpesaBaseUrl(config.environment)}/mpesa/stkpushquery/v1/query`,
      requestBody,
      {
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          Accept: 'application/json'
        },
        timeout: 15_000
      }
    );
    return response.data;
  } catch (error) {
    const safaricomData = error.response?.data || null;
    const safaricomCode = safaricomData?.errorCode || safaricomData?.ResponseCode || null;
    const safaricomMessage = String(safaricomData?.errorMessage || safaricomData?.ResponseDescription || '').trim();
    const lowerMsg = safaricomMessage.toLowerCase();
    const isTransactionNotFound = lowerMsg.includes('does not exist') || lowerMsg.includes('not exist');
    const isStillProcessing = lowerMsg.includes('being processed') || lowerMsg.includes('under processing');

    console.error(
      'M-Pesa status query failed:',
      error.response?.status || error.code || error.message,
      safaricomCode || '',
      safaricomMessage || ''
    );

    const queryError = new Error(safaricomMessage || 'M-Pesa transaction status could not be retrieved.');
    queryError.code = isTransactionNotFound ? 'MPESA_TRANSACTION_NOT_FOUND' : 'MPESA_QUERY_ERROR';
    queryError.httpStatus = error.response?.status || null;
    queryError.safaricomCode = safaricomCode;
    queryError.safaricomMessage = safaricomMessage;
    queryError.isTransactionNotFound = isTransactionNotFound;
    queryError.isStillProcessing = isStillProcessing;
    queryError.providerResponse = safaricomData;
    queryError.isOutcomeUnknown = !isTransactionNotFound;
    throw queryError;
  }
};
