import axios from 'axios';

let dbPaymentSettings = null;

export const setMpesaDbSettings = (settings) => {
  dbPaymentSettings = settings;
};

const getMpesaConfig = () => {
  const s = dbPaymentSettings?.payment || {};
  return {
    consumerKey: s.mpesaConsumerKey || process.env.MPESA_CONSUMER_KEY || 'NAGbV3G9jR7m1b7S7ZAtN8A4ZlG9n60B', // Sandbox keys
    consumerSecret: s.mpesaConsumerSecret || process.env.MPESA_CONSUMER_SECRET || 'ZAgzR7m1b7S7ZAta', // Sandbox keys
    shortCode: s.mpesaShortcode || process.env.MPESA_SHORTCODE || '174379', // Lipa Na M-Pesa Online sandbox shortcode
    tillNumber: s.mpesaTillNumber || process.env.MPESA_TILL_NUMBER || '', // Lipa Na M-Pesa Buy Goods Till Number
    storeNumber: process.env.MPESA_STORE_NUMBER || '',
    passkey: s.mpesaPasskey || process.env.MPESA_PASSKEY || 'bfb279f9aa9bdbcf158e97dd71a467cd2e0c893059b10f78e6b72ada1ed2c919', // Sandbox passkey
    environment: process.env.MPESA_ENVIRONMENT || 'sandbox',
    callbackUrl: process.env.MPESA_CALLBACK_URL || 'https://rerendet-farm.vercel.app/api/webhooks/mpesa'
  };
};

const getMpesaBaseUrl = () => {
  const config = getMpesaConfig();
  return config.environment === 'production'
    ? 'https://api.safaricom.co.ke'
    : 'https://sandbox.safaricom.co.ke';
};

let cachedToken = null;
let tokenExpiryTime = 0;

/**
 * Generates Safaricom Daraja API Access Token with local memory caching.
 */
export const getMpesaAccessToken = async () => {
  const currentTime = Date.now();

  // Reuse cached token if it exists and is valid for at least 5 more minutes (300000ms)
  if (cachedToken && tokenExpiryTime > currentTime + 300000) {
    console.log(`🔑 Reusing cached M-Pesa Access Token (valid for ${Math.round((tokenExpiryTime - currentTime) / 1000)}s)`);
    return cachedToken;
  }

  console.log('🔑 Generating fresh M-Pesa Access Token from Daraja Gateway...');
  const config = getMpesaConfig();
  console.log('Config Key length:', config.consumerKey ? config.consumerKey.length : 0);
  const baseUrl = getMpesaBaseUrl();
  const auth = Buffer.from(`${config.consumerKey}:${config.consumerSecret}`).toString('base64');

  try {
    const response = await axios.get(
      `${baseUrl}/oauth/v1/generate?grant_type=client_credentials`,
      {
        headers: {
          'Authorization': `Basic ${auth}`,
          'Accept': 'application/json'
        },
        timeout: 10000
      }
    );

    const token = response.data.access_token;
    const expiresInSeconds = parseInt(response.data.expires_in || '3599');

    // Cache the token
    cachedToken = token;
    tokenExpiryTime = currentTime + (expiresInSeconds * 1000);

    console.log(`✅ Fresh M-Pesa Access Token generated successfully. Cache set for ${expiresInSeconds}s`);
    return token;
  } catch (error) {
    console.error('❌ M-Pesa Access Token Error Response Status:', error.response?.status);
    console.error('❌ M-Pesa Access Token Error Response Data:', error.response?.data);
    console.error('❌ M-Pesa Access Token Error Message:', error.message);
    throw new Error('Failed to generate M-Pesa access token from Daraja Gateway');
  }
};

/**
 * Formats a given phone number to the required Safaricom format (2547XXXXXXXX).
 */
export const formatMpesaPhoneNumber = (phone) => {
  let cleaned = phone.replace(/\D/g, '');

  // Strip leading 2540 if user typed +254 07...
  if (cleaned.startsWith('2540')) {
    cleaned = '254' + cleaned.substring(4);
  }

  if (cleaned.startsWith('0')) {
    cleaned = '254' + cleaned.substring(1);
  } else if (cleaned.startsWith('7') || cleaned.startsWith('1')) {
    cleaned = '254' + cleaned;
  } else if (cleaned.startsWith('254') === false) {
    cleaned = '254' + cleaned;
  }

  // Double check in case prefix formatting exposed a zero
  if (cleaned.startsWith('2540')) {
    cleaned = '254' + cleaned.substring(4);
  }

  // Ensure it's 12 digits (254 + 9 digits)
  return cleaned;
};

/**
 * Initiates an M-Pesa STK Push (Lipa Na M-Pesa Online).
 * @param {string} phone - User's phone number
 * @param {number} amount - Amount in KES (must be integer/rounded)
 * @param {string} orderNumber - Unique reference number
 * @param {string} customCallbackUrl - Optional custom webhook callback URL
 */
export const initiateMpesaStkPushService = async (phone, amount, orderNumber, customCallbackUrl) => {
  if (!dbPaymentSettings) {
    try {
      const { default: Settings } = await import('../models/Settings.js');
      dbPaymentSettings = await Settings.getSettings();
    } catch (_) {}
  }

  const baseUrl = getMpesaBaseUrl();
  const token = await getMpesaAccessToken();
  const config = getMpesaConfig();
  
  // Format current timestamp (YYYYMMDDHHmmss)
  const timestamp = new Date().toISOString().replace(/[^0-9]/g, '').slice(0, -3);
  
  // Buy Goods Till Number vs Paybill logic
  const isBuyGoods = Boolean(config.tillNumber);
  const businessShortCode = isBuyGoods ? (config.storeNumber || config.tillNumber) : config.shortCode;
  const partyB = isBuyGoods ? config.tillNumber : config.shortCode;
  const transactionType = isBuyGoods ? 'CustomerBuyGoodsOnline' : 'CustomerPayBillOnline';

  // Password = Base64(ShortCode + PassKey + Timestamp)
  const password = Buffer.from(`${businessShortCode}${config.passkey}${timestamp}`).toString('base64');
  
  const formattedPhone = formatMpesaPhoneNumber(phone);
  const callbackUrl = customCallbackUrl || config.callbackUrl;

  const requestBody = {
    BusinessShortCode: businessShortCode,
    Password: password,
    Timestamp: timestamp,
    TransactionType: transactionType,
    Amount: Math.max(1, Math.round(amount)),
    PartyA: formattedPhone,
    PartyB: partyB,
    PhoneNumber: formattedPhone,
    CallBackURL: callbackUrl,
    AccountReference: orderNumber,
    TransactionDesc: `Payment for Order #${orderNumber}`
  };

  try {
    const response = await axios.post(
      `${baseUrl}/mpesa/stkpush/v1/processrequest`,
      requestBody,
      {
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Accept': 'application/json, text/plain, */*',
          'Accept-Language': 'en-US,en;q=0.9'
        }
      }
    );
    return response.data; // Includes CheckoutRequestID, MerchantRequestID, CustomerMessage
  } catch (error) {
    const safaricamData = error.response?.data;
    console.error('❌ M-Pesa STK Push Service Error:', safaricamData || error.message);
    // Attach Safaricom error code so controller can classify the failure type
    const err = new Error(safaricamData?.errorMessage || 'M-Pesa STK Push initiation failed');
    err.safaricomCode = safaricamData?.errorCode || null;
    err.isGatewayBusy = safaricamData?.errorCode === '500.003.02';
    throw err;
  }
};

/**
 * Queries the M-Pesa STK Push status.
 * @param {string} checkoutRequestId - CheckoutRequestID from STK push initiation
 */
export const queryMpesaStkStatusService = async (checkoutRequestId) => {
  if (!dbPaymentSettings) {
    try {
      const { default: Settings } = await import('../models/Settings.js');
      dbPaymentSettings = await Settings.getSettings();
    } catch (_) {}
  }

  const baseUrl = getMpesaBaseUrl();
  const token = await getMpesaAccessToken();
  const config = getMpesaConfig();

  const timestamp = new Date().toISOString().replace(/[^0-9]/g, '').slice(0, -3);
  const isBuyGoods = Boolean(config.tillNumber);
  const businessShortCode = isBuyGoods ? (config.storeNumber || config.tillNumber) : config.shortCode;
  const password = Buffer.from(`${businessShortCode}${config.passkey}${timestamp}`).toString('base64');

  const requestBody = {
    BusinessShortCode: businessShortCode,
    Password: password,
    Timestamp: timestamp,
    CheckoutRequestID: checkoutRequestId
  };

  try {
    const response = await axios.post(
      `${baseUrl}/mpesa/stkpushquery/v1/query`,
      requestBody,
      {
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
          'Accept': 'application/json, text/plain, */*',
          'Accept-Language': 'en-US,en;q=0.9'
        }
      }
    );
    return response.data; // ResultCode, ResultDesc, etc.
  } catch (error) {
    console.error(`❌ M-Pesa Query Error for ID ${checkoutRequestId}:`, error.response?.data || error.message);
    throw new Error(error.response?.data?.errorMessage || 'M-Pesa transaction query failed');
  }
};
