// utils/invoiceGenerator.js — PDF invoice, same visual language as the customer receipt
import PDFDocument from 'pdfkit';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import Settings from '../models/Settings.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const INK = '#18181B';
const MUTED = '#6B6B70';
const LINE = '#E5E5E1';
const TINT = '#F7F7F5';
const BAND = '#FAFAF8';

const formatDate = (input) => {
  const d = new Date(input);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
};
const kes = (n) => `KES ${(Number(n) || 0).toLocaleString('en-KE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * generateInvoice(order, res?)
 * - streams the PDF to res if provided
 * - otherwise resolves a Buffer (for email attachments)
 */
export const generateInvoice = (order, res = null) => {
  return new Promise(async (resolve, reject) => {
    try {
      const W = 595.28;
      const H = 841.89;
      const M = 44;
      const contentW = W - M * 2;

      let storeName = 'Rerendet Coffee';
      let storeAddress = 'Bomet, Kenya';
      let storeEmail = 'info@rerendetcoffee.com';
      let storePhone = '';
      let paybill = process.env.PAYBILL_NUMBER || '516600';
      let paybillAccount = process.env.PAYBILL_ACCOUNT || '934558';
      try {
        const settings = await Settings.getSettings();
        if (settings?.store) {
          storeName = settings.store.name || storeName;
          if (settings.store.address && settings.store.address !== 'Nairobi, Kenya') storeAddress = settings.store.address;
          storeEmail = settings.store.email || storeEmail;
          storePhone = settings.store.phone || '';
        }
        paybill = settings?.payment?.mpesaPaybillNumber || paybill;
        paybillAccount = process.env.PAYBILL_ACCOUNT || settings?.payment?.mpesaPaybillAccount || paybillAccount;
      } catch (err) {
        console.error('Error fetching settings in invoiceGenerator:', err.message);
      }

      let logoPath = null;
      for (const p of [
        path.join(__dirname, '..', 'client', 'public', 'rerendet-logo.png'),
        path.join(process.cwd(), 'client', 'public', 'rerendet-logo.png')
      ]) {
        if (fs.existsSync(p)) { logoPath = p; break; }
      }

      const doc = new PDFDocument({ size: 'A4', margin: M, bufferPages: true });
      const buffers = [];
      if (res) {
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="Rerendet-Invoice-${order.orderNumber}.pdf"`);
        doc.pipe(res);
      } else {
        doc.on('data', (c) => buffers.push(c));
        doc.on('end', () => resolve(Buffer.concat(buffers)));
        doc.on('error', reject);
      }

      const isPaid = order.paymentStatus === 'paid';
      const total = Number(order.total) || 0;
      const paid = Number(order.totalPaid) || (isPaid ? total : 0);
      const due = Math.max(0, total - paid);
      const addr = order.shippingAddress || {};
      const customerName = order.contact?.name || `${addr.firstName || ''} ${addr.lastName || ''}`.trim() || 'Customer';
      const customerPhone = order.contact?.phone || addr.phone || '';
      const customerEmail = order.contact?.email || addr.email || '';

      // Header band
      const headerH = 92;
      doc.rect(0, 0, W, headerH).fill(BAND);
      doc.rect(0, headerH, W, 0.6).fill(LINE);
      let textX = M;
      if (logoPath) {
        doc.image(logoPath, M, 24, { height: 44 });
        textX = M + 56;
      }
      doc.font('Times-Bold').fontSize(18).fillColor(INK).text(storeName, textX, 26, { width: 300 });
      doc.font('Helvetica').fontSize(9).fillColor(MUTED)
        .text(`${storeAddress}\n${storeEmail}${storePhone ? ` · ${storePhone}` : ''}`, textX, 48, { width: 300 });

      const pillLabel = isPaid ? 'Paid' : 'Due';
      const pillW = 62;
      const pillX = W - M - pillW;
      doc.roundedRect(pillX, 30, pillW, 24, 12).lineWidth(0.8).strokeColor(LINE).stroke();
      doc.circle(pillX + 14, 42, 3.5).fill(isPaid ? '#16A34A' : '#D97706');
      doc.font('Helvetica-Bold').fontSize(9.5).fillColor(INK).text(pillLabel, pillX + 24, 37);

      // Amount
      let y = headerH + 28;
      doc.font('Helvetica').fontSize(9.5).fillColor(MUTED).text(isPaid ? 'Total paid' : 'Amount due', M, y);
      doc.font('Times-Bold').fontSize(30).fillColor(INK).text(kes(isPaid ? total : due || total), M, y + 14);
      doc.font('Helvetica').fontSize(9.5).fillColor(MUTED)
        .text(`Invoice issued ${formatDate(order.createdAt || new Date())}`, M, y + 54);
      y += 86;

      // Meta
      const metaPairs = [['Invoice no.', order.orderNumber || '—'], ['Order no.', order.orderNumber || '—']];
      if (order.trackingNumber) metaPairs.push(['Tracking code', order.trackingNumber]);
      doc.rect(M, y, contentW, 0.6).fill(LINE);
      y += 12;
      const colW = contentW / metaPairs.length;
      metaPairs.forEach(([k, v], i) => {
        doc.font('Helvetica').fontSize(8).fillColor(MUTED).text(k, M + i * colW, y);
        doc.font('Helvetica-Bold').fontSize(9.5).fillColor(INK).text(String(v), M + i * colW, y + 12, { width: colW - 8 });
      });
      y += 38;
      doc.rect(M, y, contentW, 0.6).fill(LINE);
      y += 16;

      // Parties
      const half = contentW / 2 - 10;
      doc.font('Helvetica').fontSize(8.5).fillColor(MUTED).text('Billed to', M, y);
      doc.font('Helvetica-Bold').fontSize(10).fillColor(INK).text(customerName, M, y + 14, { width: half });
      doc.font('Helvetica').fontSize(9.5).fillColor(INK)
        .text([customerEmail, customerPhone].filter(Boolean).join('\n') || '—', M, y + 29, { width: half });
      const rx = M + contentW / 2 + 10;
      doc.font('Helvetica').fontSize(8.5).fillColor(MUTED).text('Delivery address', rx, y);
      const town = addr.town || addr.city || '';
      const county = addr.county ? (/county$/i.test(addr.county) ? addr.county : `${addr.county} County`) : '';
      doc.font('Helvetica').fontSize(9.5).fillColor(INK)
        .text([[addr.address, town].filter(Boolean).join(', '), `${county ? `${county}, ` : ''}Kenya`].filter(Boolean).join('\n'), rx, y + 14, { width: half });
      y += 78;

      // Items
      doc.rect(M, y, contentW, 0.6).fill(LINE);
      y += 12;
      (order.items || []).forEach((item) => {
        if (y > H - 230) {
          doc.addPage();
          y = M;
        }
        const qty = Number(item.quantity) || 1;
        const price = Number(item.price) || 0;
        doc.font('Helvetica-Bold').fontSize(10).fillColor(INK).text(item.name || 'Rerendet Coffee', M, y, { width: contentW - 130 });
        doc.font('Helvetica-Bold').fontSize(10).fillColor(INK).text(kes(price * qty), M, y, { width: contentW, align: 'right' });
        const variant = [item.size, item.grind].filter(Boolean).join(' · ');
        doc.font('Helvetica').fontSize(8.5).fillColor(MUTED)
          .text(`${variant ? `${variant} · ` : ''}Qty ${qty} · ${kes(price)} each`, M, y + 14, { width: contentW - 130 });
        y += 38;
        doc.rect(M, y - 8, contentW, 0.4).fill(LINE);
      });

      // Totals
      const row = (label, value) => {
        doc.font('Helvetica').fontSize(9.5).fillColor(MUTED).text(label, M, y);
        doc.font('Helvetica').fontSize(9.5).fillColor(INK).text(value, M, y, { width: contentW, align: 'right' });
        y += 18;
      };
      y += 4;
      row('Subtotal', kes(order.subtotal || 0));
      if ((order.discountAmount || 0) > 0) row('Discount', `− ${kes(order.discountAmount)}`);
      if ((order.tax || 0) > 0) row('VAT', kes(order.tax));
      row('Delivery', (order.shippingCost || 0) > 0 ? kes(order.shippingCost) : 'Free');
      if (paid > 0 && !isPaid) row('Paid so far', `− ${kes(paid)}`);
      y += 4;
      doc.rect(M, y, contentW, 0.6).fill(LINE);
      y += 10;
      doc.font('Helvetica-Bold').fontSize(13).fillColor(INK).text(isPaid ? 'Total paid' : 'Total due', M, y);
      doc.font('Helvetica-Bold').fontSize(13).fillColor(INK).text(kes(isPaid ? total : due), M, y, { width: contentW, align: 'right' });
      y += 30;

      // Footer: how to pay
      const footerH = 92;
      const footerY = Math.max(y + 10, H - footerH - 10);
      doc.rect(0, footerY, W, footerH).fill(TINT);
      if (!isPaid) {
        doc.font('Helvetica-Bold').fontSize(9.5).fillColor(INK).text('How to pay', M, footerY + 14);
        doc.font('Helvetica').fontSize(8.8).fillColor(MUTED)
          .text(`M-Pesa Paybill ${paybill} · Account ${paybillAccount} · Reference ${order.orderNumber || ''}`, M, footerY + 28, { width: contentW });
        doc.font('Helvetica-Bold').fontSize(9.5).fillColor(INK).text('Questions about this invoice?', M, footerY + 48);
        doc.font('Helvetica').fontSize(8.8).fillColor(MUTED)
          .text(`${storeEmail}${storePhone ? ` · ${storePhone}` : ''}`, M, footerY + 62, { width: contentW });
      } else {
        doc.font('Helvetica-Bold').fontSize(9.5).fillColor(INK).text('Questions about your order?', M, footerY + 18);
        doc.font('Helvetica').fontSize(8.8).fillColor(MUTED)
          .text(`${storeEmail}${storePhone ? ` · ${storePhone}` : ''}\nThank you for shopping with ${storeName}.`, M, footerY + 34, { width: contentW });
      }

      doc.end();
    } catch (err) {
      console.error('❌ Invoice generation error:', err);
      if (res && !res.headersSent) res.status(500).send('Error generating invoice');
      else reject(err);
    }
  });
};

export default generateInvoice;
