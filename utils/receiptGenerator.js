// utils/receiptGenerator.js — Official Rerendet Coffee Payment Receipt PDF Generator (No KRA, No Excess Green)
import PDFDocument from 'pdfkit';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import mongoose from 'mongoose';
import Settings from '../models/Settings.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Format a Date to "23 Nov 2026, 9:55 AM"
 */
const formatDateTime = (dateInput) => {
  try {
    const d = new Date(dateInput);
    if (isNaN(d.getTime())) return '—';
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const day = d.getDate();
    const month = months[d.getMonth()];
    const year = d.getFullYear();
    let hours = d.getHours();
    const minutes = String(d.getMinutes()).padStart(2, '0');
    const ampm = hours >= 12 ? 'PM' : 'AM';
    hours = hours % 12 || 12;
    return `${day} ${month} ${year}, ${hours}:${minutes} ${ampm}`;
  } catch {
    return '—';
  }
};

/**
 * Format currency to standard KES format: "2,500.00"
 */
const formatKES = (num) => {
  const n = Number(num) || 0;
  return n.toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};

/**
 * Standard clean receipt number: REC-YYYY-XXXXXX (NEVER an M-Pesa code)
 */
export const generateReceiptNumber = (orderNumber = '') => {
  const trimmed = String(orderNumber || '').trim().replace(/^#/, '');
  if (/^(RF|ORD)-/i.test(trimmed)) {
    return trimmed.replace(/^(RF|ORD)-/i, 'REC-').toUpperCase();
  }
  const digits = trimmed.replace(/[^0-9-]/g, '').replace(/^-+|-+$/g, '');
  if (digits && digits.replace(/[^0-9]/g, '').length >= 4) {
    return `REC-${digits}`;
  }
  const now = new Date();
  const yyyy = now.getFullYear();
  const rand = Math.floor(100000 + Math.random() * 900000);
  return `REC-${yyyy}-${rand}`;
};

/**
 * Resolves a guaranteed REC-... official receipt number and separate M-Pesa/gateway transaction reference.
 * Ensures an M-Pesa confirmation code is NEVER treated or displayed as the Receipt No.
 */
export const resolveReceiptIdentifiers = (order = {}) => {
  const rawReceipt = String(order?.receipt?.receiptNumber || '').trim().replace(/^#/, '');
  const isOfficialRec = /^REC-/i.test(rawReceipt);

  const cleanReceiptNo = isOfficialRec
    ? rawReceipt.toUpperCase()
    : generateReceiptNumber(order?.orderNumber);

  const candidateRefs = [
    order?.paymentConfirmation?.mpesaCode,
    Array.isArray(order?.paymentConfirmations) && order.paymentConfirmations.length > 0
      ? order.paymentConfirmations[order.paymentConfirmations.length - 1]?.mpesaCode
      : null,
    order?.transactionId && !/^#?REC-/i.test(String(order.transactionId)) ? order.transactionId : null,
    !isOfficialRec && rawReceipt ? rawReceipt : null,
    order?.paymentReporting?.mpesaCode
  ];

  let transactionRef = null;
  for (const cand of candidateRefs) {
    const val = String(cand || '').trim();
    if (val && !/^#?REC-/i.test(val) && !/^COD-/i.test(val)) {
      transactionRef = val;
      break;
    }
  }

  return { cleanReceiptNo, transactionRef };
};

/**
 * Generate Official Digital Payment Receipt PDF
 * Strictly NO KRA PIN, NO VAT unless admin enabled order.tax > 0, and clean neutral palette with brand logo.
 * @param {Object} order - Populated Mongoose order document
 * @param {Object|null} res - Express response object (optional, if streaming download)
 * @returns {Promise<Buffer>} - Resolves to PDF Buffer if res is null
 */
export const generateReceiptPDF = async (order, res = null) => {
  return new Promise(async (resolve, reject) => {
    try {
      const W = 595.28; // A4 Width (points)
      const H = 841.89; // A4 Height (points)
      const M = 44;     // Left/Right Margin (points)
      const contentW = W - (M * 2);

      // Dynamic store info (Strictly NO KRA PIN)
      let storeName = 'Rerendet Coffee';
      let storeAddress = 'Bomet, Kenya';
      let storeEmail = process.env.SUPPORT_EMAIL || process.env.EMAIL_USER || 'info@rerendetcoffee.com';
      let storePhone = process.env.WHATSAPP_NUMBER ? `+${process.env.WHATSAPP_NUMBER}` : '+254 705 684 894';

      if (mongoose.connection && mongoose.connection.readyState === 1) {
        try {
          const settings = await Settings.getSettings();
          if (settings?.store) {
            if (settings.store.name) storeName = settings.store.name;
            if (settings.store.address) storeAddress = settings.store.address;
            if (settings.store.email) storeEmail = settings.store.email;
            if (settings.store.phone) storePhone = settings.store.phone;
          }
          if (settings?.support) {
            if (!settings?.store?.email && settings.support.email) storeEmail = settings.support.email;
            if (!settings?.store?.phone && settings.support.phone) storePhone = settings.support.phone;
          }
        } catch (err) {
          console.warn('Warning: Could not fetch store settings for receipt:', err.message);
        }
      }

      // Resolve brand logo
      let resolvedLogoPath = null;
      try {
        const possiblePaths = [
          path.join(__dirname, '..', 'client', 'public', 'rerendet-logo.png'),
          path.join(process.cwd(), 'client', 'public', 'rerendet-logo.png')
        ];
        for (const p of possiblePaths) {
          if (fs.existsSync(p)) {
            resolvedLogoPath = p;
            break;
          }
        }
      } catch (err) {
        console.warn('Warning: Could not resolve logo for receipt:', err.message);
      }

      const doc = new PDFDocument({
        size: 'A4',
        margin: 0,
        bufferPages: true,
        autoFirstPage: true
      });

      const buffers = [];

      // Clean Receipt No (strictly REC-...) & separate Transaction Ref
      const { cleanReceiptNo, transactionRef } = resolveReceiptIdentifiers(order);

      const isPaid =
        order.paymentStatus === 'paid' ||
        order.status === 'paid' ||
        (order.totalPaid > 0 && order.totalPaid >= (order.total || 1));
      const receiptDate = formatDateTime(order.receipt?.issueDate || order.createdAt || new Date());

      // Pre-compute items and totals upfront before streaming
      const items = order.items && order.items.length > 0 ? order.items : [];
      let calculatedSubtotal = 0;
      items.forEach((item) => {
        const itemQty = Number(item.quantity) || 1;
        const itemPrice = Number(item.price ?? item.unitPrice ?? 0);
        calculatedSubtotal += itemQty * itemPrice;
      });

      const subtotal = Number(order.subtotal || order.itemsTotal || calculatedSubtotal);
      const shippingCost = Number(order.shippingCost ?? order.deliveryFee ?? 0);
      const discount = Number(order.discountAmount ?? order.discount ?? 0);
      const grandTotal = Number(order.totalAmount ?? order.total ?? (calculatedSubtotal + shippingCost - discount));
      const orderTax = Number(order.tax || 0);

      // Stream setup
      if (res) {
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="Receipt-${order.orderNumber}.pdf"`);
        doc.pipe(res);
        doc.on('end', () => resolve());
      } else {
        doc.on('data', chunk => buffers.push(chunk));
        doc.on('end', () => resolve(Buffer.concat(buffers)));
      }

      // Colors (Neutral Warm Paper & Crisp Ink — zero heavy green)
      const INK = '#18181B';
      const MUTED = '#6B6B70';
      const LINE = '#E5E5E1';
      const TINT = '#F7F7F5';
      const HEADER_BG = '#FAFAF8';

      // Page background
      doc.rect(0, 0, W, H).fill('#FFFFFF');

      // ── 1. HEADER BAND ──
      const headerH = 92;
      doc.rect(0, 0, W, headerH).fill(HEADER_BG);
      doc.moveTo(0, headerH).lineTo(W, headerH).strokeColor(LINE).lineWidth(1).stroke();

      let curY = 24;
      if (resolvedLogoPath) {
        try {
          doc.image(resolvedLogoPath, M, curY - 4, { height: 50 });
        } catch (_) {}
      }

      const brandTextX = resolvedLogoPath ? M + 62 : M;
      doc.font('Times-Bold').fontSize(18).fillColor(INK)
         .text(storeName, brandTextX, curY);

      doc.font('Helvetica').fontSize(9).fillColor(MUTED)
         .text(storeAddress, brandTextX, curY + 23)
         .text(`${storeEmail} · ${storePhone}`, brandTextX, curY + 36);

      // Subtle Status Pill (White pill, hairline border, small status dot, dark ink text)
      const statusText = isPaid ? 'Paid' : 'Pending';
      const dotColor = isPaid ? '#228B54' : '#D97706';
      const pillW = isPaid ? 64 : 78;
      const pillX = W - M - pillW;
      const pillY = curY + 4;

      doc.roundedRect(pillX, pillY, pillW, 24, 12).fillAndStroke('#FFFFFF', LINE);
      doc.circle(pillX + 14, pillY + 12, 3.5).fill(dotColor);
      doc.font('Helvetica-Bold').fontSize(9.5).fillColor(INK)
         .text(statusText, pillX + 23, pillY + 7.5);

      curY = headerH + 26;

      // ── 2. HERO AMOUNT ──
      doc.font('Helvetica').fontSize(9.5).fillColor(MUTED)
         .text(isPaid ? 'Total paid' : 'Total amount', M, curY);
      curY += 15;

      doc.font('Times-Bold').fontSize(30).fillColor(INK)
         .text(`KES ${formatKES(grandTotal)}`, M, curY);
      curY += 36;

      const payMethodLabel = order.paymentMethod === 'cod'
        ? 'Cash on Delivery'
        : (order.paymentMethod === 'paybill' ? 'M-Pesa Paybill' : (order.paymentMethod === 'card' ? 'Card' : 'M-Pesa'));

      doc.font('Helvetica').fontSize(9.5).fillColor(MUTED)
         .text(`via ${payMethodLabel} on ${receiptDate}`, M, curY);
      curY += 24;

      // ── 3. METADATA CARD ──
      const metaCells = [
        { label: 'Receipt no.', value: cleanReceiptNo },
        { label: 'Order no.', value: String(order.orderNumber || '—') }
      ];
      if (transactionRef) {
        metaCells.push({ label: 'M-Pesa transaction ref.', value: transactionRef });
      }
      if (order.trackingNumber) {
        metaCells.push({ label: 'Tracking code', value: String(order.trackingNumber) });
      }

      const metaBoxH = 48;
      doc.roundedRect(M, curY, contentW, metaBoxH, 6).fillAndStroke(TINT, LINE);

      const cellW = (contentW - 28) / metaCells.length;
      metaCells.forEach((cell, idx) => {
        const cx = M + 14 + idx * cellW;
        doc.font('Helvetica').fontSize(8).fillColor(MUTED)
           .text(cell.label, cx, curY + 11, { width: cellW - 8, ellipsis: true });
        doc.font('Helvetica-Bold').fontSize(9.5).fillColor(INK)
           .text(cell.value, cx, curY + 24, { width: cellW - 8, ellipsis: true });
      });

      curY += metaBoxH + 20;

      // ── 4. CUSTOMER & DELIVERY ADDRESS ──
      const addr = order.shippingAddress || {};
      const customerFullName =
        order.contact?.name ||
        `${addr.firstName || ''} ${addr.lastName || ''}`.trim() ||
        order.user?.name ||
        'Customer';
      const customerEmail = order.contact?.email || addr.email || order.user?.email || '—';
      const customerPhone = order.contact?.phone || addr.phone || order.user?.phone || '—';

      const shippingTown = addr.town || addr.city || 'Bomet';
      const rawCounty = addr.county || 'Bomet';
      const shippingCounty = /county$/i.test(rawCounty.trim()) ? rawCounty.trim() : `${rawCounty.trim()} County`;
      const shippingStreet = (addr.address || '').trim();
      const deliveryLine1 = [shippingStreet, shippingTown].filter(Boolean).join(', ');
      const deliveryLine2 = `${shippingCounty}, Kenya`;

      const colHalfW = (contentW - 24) / 2;
      const rightPartyX = M + colHalfW + 24;

      doc.font('Helvetica').fontSize(8.5).fillColor(MUTED).text('Customer', M, curY);
      doc.font('Helvetica-Bold').fontSize(10).fillColor(INK).text(customerFullName, M, curY + 14, { width: colHalfW });
      doc.font('Helvetica').fontSize(9.5).fillColor(INK)
         .text(customerEmail, M, curY + 28, { width: colHalfW })
         .text(customerPhone, M, curY + 42, { width: colHalfW });

      doc.font('Helvetica').fontSize(8.5).fillColor(MUTED).text('Delivery address', rightPartyX, curY);
      doc.font('Helvetica').fontSize(9.5).fillColor(INK)
         .text(deliveryLine1, rightPartyX, curY + 14, { width: colHalfW })
         .text(deliveryLine2, rightPartyX, curY + 28, { width: colHalfW });

      curY += 68;

      // ── 5. LINE ITEMS (Clean 2x2 Editorial Rows) ──
      doc.moveTo(M, curY).lineTo(W - M, curY).strokeColor(LINE).lineWidth(1).stroke();

      items.forEach((item) => {
        const itemQty = Number(item.quantity) || 1;
        const itemPrice = Number(item.price ?? item.unitPrice ?? 0);
        const lineTotal = itemQty * itemPrice;

        const itemName = item.name || item.product?.name || 'Rerendet AA Arabica Reserve';
        const itemVariant = [item.size || '250g', item.grind ? item.grind : 'Whole beans'].filter(Boolean).join(' · ');

        const rowH = 44;
        doc.font('Helvetica-Bold').fontSize(10).fillColor(INK)
           .text(itemName, M, curY + 9, { width: contentW - 130, ellipsis: true });
        doc.font('Helvetica').fontSize(8.5).fillColor(MUTED)
           .text(itemVariant, M, curY + 23, { width: contentW - 130, ellipsis: true });

        doc.font('Helvetica-Bold').fontSize(10).fillColor(INK)
           .text(`KES ${formatKES(lineTotal)}`, M + contentW - 120, curY + 9, { width: 120, align: 'right' });
        doc.font('Helvetica').fontSize(8.5).fillColor(MUTED)
           .text(`KES ${formatKES(itemPrice)} each · Qty ${itemQty}`, M + contentW - 160, curY + 23, { width: 160, align: 'right' });

        curY += rowH;
        doc.moveTo(M, curY).lineTo(W - M, curY).strokeColor(LINE).lineWidth(1).stroke();
      });

      curY += 12;

      // ── 6. TOTALS BREAKDOWN (Strictly NO VAT unless order.tax > 0) ──
      const drawTotalRow = (label, valueText) => {
        doc.font('Helvetica').fontSize(9.5).fillColor(MUTED).text(label, M, curY);
        doc.font('Helvetica').fontSize(9.5).fillColor(INK).text(valueText, M, curY, { width: contentW, align: 'right' });
        curY += 18;
      };

      drawTotalRow('Subtotal', `KES ${formatKES(subtotal)}`);

      if (discount > 0) {
        drawTotalRow('Discount', `- KES ${formatKES(discount)}`);
      }

      if (orderTax > 0) {
        drawTotalRow('VAT', `KES ${formatKES(orderTax)}`);
      }

      drawTotalRow('Delivery (Highland delivery)', shippingCost > 0 ? `KES ${formatKES(shippingCost)}` : 'Free');

      curY += 4;
      doc.moveTo(M, curY).lineTo(W - M, curY).strokeColor(INK).lineWidth(1.5).stroke();
      curY += 10;

      doc.font('Helvetica-Bold').fontSize(13).fillColor(INK)
         .text(isPaid ? 'Total paid' : 'Total due', M, curY);
      doc.font('Helvetica-Bold').fontSize(13).fillColor(INK)
         .text(`KES ${formatKES(grandTotal)}`, M, curY, { width: contentW, align: 'right' });

      // ── 7. FOOTER BAND ──
      const footerH = 86;
      const footerY = H - footerH;
      doc.rect(0, footerY, W, footerH).fill(TINT);
      doc.moveTo(0, footerY).lineTo(W, footerY).strokeColor(LINE).lineWidth(1).stroke();

      doc.font('Helvetica-Bold').fontSize(9.5).fillColor(INK)
         .text('Questions about your order?', 0, footerY + 16, { align: 'center', width: W });
      doc.font('Helvetica').fontSize(8.8).fillColor(MUTED)
         .text(`${storeEmail} · ${storePhone}`, 0, footerY + 31, { align: 'center', width: W })
         .text('Returns and refunds: rerendet.com/refund-policy', 0, footerY + 44, { align: 'center', width: W })
         .text(`Thank you for shopping with ${storeName}.`, 0, footerY + 62, { align: 'center', width: W });

      doc.end();
    } catch (err) {
      console.error('Receipt PDF generation error:', err);
      reject(err);
    }
  });
};
