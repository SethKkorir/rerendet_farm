// utils/realSendEmail.js
import nodemailer from 'nodemailer';
import mongoose from 'mongoose';
import Settings from '../models/Settings.js';
import {
  buildUnsubscribeLinks,
  injectUnsubscribeFooter,
  isEmailUnsubscribed
} from './unsubscribeToken.js';

const realSendEmail = async (options) => {
  try {
    const recipient = options.email || options.to;
    console.log('[Direct SMTP] Attempting to send email to:', recipient);

    const isMarketingEmail = options.category === 'marketing' || options.includeUnsubscribe === true;

    // Enforce opt-out for all marketing & promotional emails before sending
    if (isMarketingEmail && recipient && !options.bypassUnsubscribeCheck) {
      const optedOut = await isEmailUnsubscribed(recipient);
      if (optedOut) {
        console.log(`⏭️ [Unsubscribe Guard] Skipping marketing email to opted-out recipient: ${recipient}`);
        return { skipped: true, reason: 'unsubscribed', messageId: null };
      }
    }

    // Fetch dynamic settings from DB if connected
    let emailConfig = null;
    if (mongoose.connection && mongoose.connection.readyState === 1) {
      try {
        const settings = await Settings.getSettings();
        emailConfig = settings?.email;
      } catch (err) {
        console.warn('⚠️ Could not fetch email settings from DB, using ENV:', err.message);
      }
    }
    const isMock = options.mock || false;

    // Determine config source: DB or ENV
    let transporterConfig = null;
    let fromEmail = process.env.EMAIL_FROM;

    if (emailConfig && emailConfig.enabled && emailConfig.host) {
      console.log('🔧 Using DB SMTP Configuration:', emailConfig.host);
      transporterConfig = {
        host: emailConfig.host,
        port: emailConfig.port,
        secure: emailConfig.secure,
        auth: {
          user: emailConfig.auth.user,
          pass: emailConfig.auth.pass,
        },
      };
      if (emailConfig.from) {
        fromEmail = emailConfig.from;
      }
    } else if (process.env.EMAIL_HOST && process.env.EMAIL_USER && (process.env.EMAIL_PASS || process.env.EMAIL_PASSWORD)) {
      const port = Number(process.env.EMAIL_PORT) || 587;
      console.log(`🔧 Using ENV SMTP Configuration: ${process.env.EMAIL_HOST}:${port}`);
      transporterConfig = {
        host: process.env.EMAIL_HOST,
        port,
        secure: port === 465,
        auth: {
          user: process.env.EMAIL_USER,
          pass: process.env.EMAIL_PASS || process.env.EMAIL_PASSWORD,
        },
      };
      if (!fromEmail && process.env.EMAIL_USER) {
        fromEmail = `"${process.env.EMAIL_FROM_NAME || 'Rerendet Coffee'}" <${process.env.EMAIL_USER}>`;
      }
    } else if (process.env.EMAIL_USER && (process.env.EMAIL_PASS || process.env.EMAIL_PASSWORD)) {
      console.log('🔧 Using ENV SMTP Configuration (Gmail Fallback)');
      transporterConfig = {
        service: 'gmail',
        auth: {
          user: process.env.EMAIL_USER,
          pass: process.env.EMAIL_PASS || process.env.EMAIL_PASSWORD,
        },
      };
      if (!fromEmail && process.env.EMAIL_USER) {
        fromEmail = `"${process.env.EMAIL_FROM_NAME || 'Rerendet Coffee'}" <${process.env.EMAIL_USER}>`;
      }
    } else {
      console.warn('⚠️ No email credentials found (DB or ENV).');
      transporterConfig = null;
    }

    if (!fromEmail) {
      fromEmail = `"${process.env.EMAIL_FROM_NAME || 'Rerendet Coffee'}" <${process.env.EMAIL_USER || 'noreply@rerendetcoffee.com'}>`;
    }

    if (!transporterConfig || isMock) {
      console.log('📝 [MOCK EMAIL]');
      console.log('   From:', fromEmail);
      console.log('   To:', options.to || options.email);
      console.log('   Subject:', options.subject);

      const codeMatch = options.html ? options.html.match(/>(\d{6})</) : null;
      if (codeMatch) {
        console.log('   🔑 Verification Code:', codeMatch[1]);
      }

      console.log('✅ Mock email "sent" successfully.');
      return { messageId: 'mock-email-id-123' };
    }

    const transporter = nodemailer.createTransport(transporterConfig);

    const normalizedAttachments = Array.isArray(options.attachments)
      ? options.attachments.map((att) => {
          if (att?.content && typeof att.content === 'object' && att.content.type === 'Buffer' && Array.isArray(att.content.data)) {
            return { ...att, content: Buffer.from(att.content.data) };
          }
          return att;
        })
      : options.attachments;

    // Prepare HTML & RFC 8058 List-Unsubscribe headers for marketing/promotional emails
    let finalHtml = options.html;
    let extraHeaders = options.headers ? { ...options.headers } : undefined;

    if (isMarketingEmail && recipient && typeof recipient === 'string' && recipient.includes('@')) {
      try {
        const { pageUrl, oneClickUrl } = buildUnsubscribeLinks({
          email: recipient,
          campaignId: options.campaignId || null,
          category: 'marketing'
        });

        finalHtml = injectUnsubscribeFooter(finalHtml, {
          unsubscribeUrl: pageUrl,
          unsubscribeText: emailConfig?.unsubscribeText || 'Unsubscribe'
        });

        extraHeaders = {
          ...(extraHeaders || {}),
          'List-Unsubscribe': `<${oneClickUrl}>, <${pageUrl}>`,
          'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click'
        };
      } catch (unsubErr) {
        console.warn('⚠️ Failed to attach unsubscribe metadata:', unsubErr.message);
      }
    }

    const mailOptions = {
      from: fromEmail,
      to: options.to || options.email,
      subject: options.subject,
      text: options.text,
      html: finalHtml,
      attachments: normalizedAttachments,
      ...(extraHeaders ? { headers: extraHeaders } : {})
    };

    const info = await transporter.sendMail(mailOptions);
    console.log('✅ REAL EMAIL SENT SUCCESSFULLY via SMTP!');
    console.log('📧 Message ID:', info.messageId);

    return info;

  } catch (error) {
    console.error('❌ Direct SMTP FAILED:', error.message);

    if (options.html && process.env.NODE_ENV === 'development') {
      const codeMatch = options.html.match(/>(\d{6})</);
      if (codeMatch) {
        console.log('\n----------------------------------------');
        console.log('🔢 FALLBACK 2FA CODE (Terminal Only):', codeMatch[1]);
        console.log('----------------------------------------\n');
      }
    }

    throw new Error(process.env.NODE_ENV === 'production' ? 'Email service currently unavailable' : error.message);
  }
};

export default realSendEmail;
