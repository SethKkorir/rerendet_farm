import sendEmail from './sendEmail.js';
import realSendEmail from './realSendEmail.js';
import { getOrderConfirmationEmail, getPaymentConfirmedWithReceiptEmail } from './emailTemplates.js';
import { generateReceiptPDF, resolveReceiptIdentifiers } from './receiptGenerator.js';
import Settings from '../models/Settings.js';

/**
 * Sends the Order Confirmation Email (and attaches the Official PDF Receipt when paid) to the customer.
 * @param {object} order - The Order document
 * @param {object} options - Options { direct: boolean }
 */
export const sendOrderConfirmationEmailHelper = async (order, { direct = false } = {}) => {
  try {
    const method = String(order.paymentMethod || '').toLowerCase();
    const isPaid =
      order.paymentStatus === 'paid' ||
      order.status === 'paid' ||
      (order.totalPaid > 0 && order.totalPaid >= (order.total || 1));

    // For Paybill and M-Pesa STK orders, do NOT send premature unpaid order summary emails;
    // STK sends the full confirmation + attached PDF receipt immediately upon STK payment settlement.
    if ((method === 'paybill' || method === 'mpesa') && !isPaid) {
      return;
    }

    let logoUrl;
    try {
      const settings = await Settings.getSettings();
      logoUrl = settings?.store?.logo;
    } catch (e) {
      console.error('Error loading settings logo for order confirmation email:', e);
    }

    const recipientEmail = order.contact?.email || order.shippingAddress?.email || order.user?.email;
    const recipientName =
      order.contact?.name ||
      order.shippingAddress?.name ||
      (order.shippingAddress?.firstName ? `${order.shippingAddress.firstName} ${order.shippingAddress?.lastName || ''}`.trim() : null) ||
      (order.user?.firstName ? `${order.user.firstName} ${order.user?.lastName || ''}`.trim() : null) ||
      'Valued Customer';

    if (!recipientEmail) {
      console.warn(`⚠️ [Order Email] No recipient email found for order #${order?.orderNumber || 'unknown'}`);
      return;
    }

    const sendFn = direct ? realSendEmail : sendEmail;

    if (isPaid) {
      const { cleanReceiptNo, transactionRef } = resolveReceiptIdentifiers(order);
      if (!order.receipt || !/^#?REC-/i.test(String(order.receipt.receiptNumber || ''))) {
        order.receipt = {
          ...(order.receipt || {}),
          receiptNumber: cleanReceiptNo,
          issueDate: order.receipt?.issueDate || new Date(),
          paymentType: order.receipt?.paymentType || 'full',
          amountReceived: order.totalPaid || order.total,
          outstandingBalance: 0,
          generatedAt: order.receipt?.generatedAt || new Date()
        };
      }

      const pdfBuffer = await generateReceiptPDF(order);
      const emailHtml = getPaymentConfirmedWithReceiptEmail(
        recipientName,
        order.orderNumber,
        cleanReceiptNo,
        order.totalPaid || order.total,
        logoUrl,
        order._id.toString(),
        order.trackingNumber,
        order.items || [],
        order.shippingCost ?? order.deliveryFee ?? 0,
        order.subtotal ?? order.itemsTotal ?? 0,
        order.discountAmount ?? order.discount ?? 0,
        transactionRef
      );

      await sendFn({
        to: recipientEmail,
        subject: `Payment Confirmed & Receipt - Order #${order.orderNumber} - Rerendet Coffee`,
        html: emailHtml,
        attachments: [
          {
            filename: `Rerendet-Receipt-${cleanReceiptNo}.pdf`,
            content: pdfBuffer,
            contentType: 'application/pdf'
          }
        ]
      });

      console.log(`📧 Payment confirmation email with PDF receipt (${cleanReceiptNo}) sent to ${recipientEmail} for order #${order.orderNumber}`);
    } else {
      // Unpaid COD order confirmation
      const emailHtml = getOrderConfirmationEmail(
        recipientName,
        order.orderNumber,
        order.items,
        order.total,
        order.trackingNumber,
        logoUrl,
        order._id.toString()
      );

      await sendFn({
        to: recipientEmail,
        subject: `Order Confirmed - #${order.orderNumber} - Rerendet Coffee`,
        html: emailHtml
      });

      console.log(`📧 Order confirmation email sent to ${recipientEmail} for order #${order.orderNumber}`);
    }

    // Trigger Admin Alert for new order
    try {
      const { sendNewOrderAdminAlert } = await import('./adminNotificationService.js');
      await sendNewOrderAdminAlert(order);
    } catch (alertErr) {
      console.warn('⚠️ Admin new order alert non-blocking warning:', alertErr.message);
    }
  } catch (error) {
    console.error(`❌ Failed to send order confirmation email for order #${order?.orderNumber || 'unknown'}:`, error);
  }
};
