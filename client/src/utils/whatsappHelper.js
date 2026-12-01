// client/src/utils/whatsappHelper.js

export const DEFAULT_WHATSAPP_NUMBER = '254705684894';

/**
 * Extracts and cleans the active WhatsApp phone number configured in Admin Settings.
 * Checks in order of priority:
 * 1. publicSettings.payment.whatsappNumber
 * 2. publicSettings.whatsappSupport.phoneNumber
 * 3. publicSettings.seo.social.whatsapp
 * 
 * @param {Object} publicSettings - AppContext publicSettings
 * @returns {string} Clean numeric phone format (e.g. 254705684894)
 */
export const getAdminWhatsAppNumber = (publicSettings) => {
  const raw = publicSettings?.payment?.whatsappNumber
    || publicSettings?.whatsappSupport?.phoneNumber
    || publicSettings?.seo?.social?.whatsapp
    || '';

  if (!raw) return DEFAULT_WHATSAPP_NUMBER;

  // If the admin saved a full wa.me link (e.g. https://wa.me/254705684894)
  if (raw.includes('wa.me/')) {
    const after = raw.split('wa.me/')[1]?.split('?')[0];
    const cleaned = after?.replace(/\D/g, '');
    if (cleaned && cleaned.length >= 9) return cleaned;
  }

  // Extract all digit characters
  let digits = raw.replace(/\D/g, '');
  if (!digits) return DEFAULT_WHATSAPP_NUMBER;

  // Convert a local Kenyan number (e.g. 0705684894 -> 254705684894)
  if (digits.startsWith('0') && digits.length === 10) {
    digits = '254' + digits.slice(1);
  } else if ((digits.startsWith('7') || digits.startsWith('1')) && digits.length === 9) {
    digits = '254' + digits;
  }

  return digits;
};

/**
 * Returns a formatted WhatsApp chat URL for customer inquiries with pre-filled message.
 * 
 * @param {Object} publicSettings - AppContext publicSettings
 * @param {string} message - Pre-filled message
 * @returns {string} Formatted WhatsApp URL
 */
export const getWhatsAppLink = (publicSettings, message = '') => {
  const phone = getAdminWhatsAppNumber(publicSettings);
  const text = encodeURIComponent(message || 'Hi Rerendet Coffee! I am browsing your online store and have a question.');
  return `https://wa.me/${phone}?text=${text}`;
};
