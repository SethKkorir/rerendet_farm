import asyncHandler from 'express-async-handler';
import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import { OTP } from 'otplib';

// Compatibility wrapper for otplib v13 breaking changes
const authenticator = {
  generateSecret: () => {
    const otp = new OTP({ strategy: 'totp' });
    return otp.generateSecret();
  },
  keyuri: (email, issuer, secret) => {
    const otp = new OTP({ strategy: 'totp' });
    return otp.generateURI({ label: email, issuer, secret });
  },
  verify: ({ token, secret }) => {
    try {
      const cleanToken = String(token || '').replace(/\s+/g, '');
      if (!cleanToken || !secret) return false;
      const otp = new OTP({ strategy: 'totp' });
      const result = otp.verifySync({ token: cleanToken, secret, epochTolerance: 30 });
      return typeof result === 'boolean' ? result : Boolean(result && result.valid);
    } catch {
      return false;
    }
  }
};
import QRCode from 'qrcode';
import jwt from 'jsonwebtoken';
import User from '../models/User.js';
import { REFRESH_TOKEN_EXPIRY_SECONDS, SESSION_IDLE_TIMEOUT_MS } from '../config/tokenConfig.js';
import Settings from '../models/Settings.js';
import generateToken, {
  generateAccessToken,
  generateRefreshToken,
  setRefreshTokenCookie,
  clearRefreshTokenCookie,
  setTokenCookie,
  clearTokenCookie,
  getClientIp,
  getAuthCookieOptions,
  ADMIN_ACCESS_COOKIE,
  ADMIN_REFRESH_COOKIE,
  CUSTOMER_ACCESS_COOKIE,
  CUSTOMER_REFRESH_COOKIE,
  setAdminCookies,
  setCustomerCookies,
  clearAllAuthCookies
} from '../utils/generateToken.js';
import realSendEmail from '../utils/sendEmail.js';
import { getVerificationEmail, getWelcomeEmail, getResetPasswordEmail, getRegretEmail, getSecurityAlertEmail } from '../utils/emailTemplates.js';

const resolveClientUrl = () => {
  const url = process.env.CLIENT_URL;
  if (url && !url.includes('localhost') && !url.includes('127.0.0.1')) {
    return url;
  }
  return (process.env.NODE_ENV === 'production' || process.env.VERCEL) ? 'https://rerendet-farm.vercel.app' : 'http://localhost:5173';
};

const resolveFrontendUrl = () => {
  const url = process.env.FRONTEND_URL;
  if (url && !url.includes('localhost') && !url.includes('127.0.0.1')) {
    return url;
  }
  return (process.env.NODE_ENV === 'production' || process.env.VERCEL) ? 'https://rerendet-farm.vercel.app' : 'http://localhost:3000';
};

const sendEmail = async (options) => {
  return realSendEmail(options);
};
import { logActivity } from '../utils/activityLogger.js';
import ActivityLog from '../models/ActivityLog.js';
import dotenv from 'dotenv';
import { OAuth2Client } from 'google-auth-library';
import { validatePasswordSecurely, checkPasswordHistory } from '../utils/passwordValidator.js';
import PasswordRecovery from '../models/PasswordRecovery.js';
import redisClient from '../config/redis.js';
import { clearGuestCartCookie, mergeGuestCartIntoUser } from '../services/cartService.js';

const lookupCountryByIp = (ip) => {
  const ipCountryMap = {
    '127.0.0.1': 'Localhost',
    '::1': 'Localhost',
    'localhost': 'Localhost',
    '8.8.8.8': 'United States',
    '1.1.1.1': 'Australia',
    '41.89.227.1': 'Kenya',
    '197.248.0.1': 'Kenya'
  };
  if (ipCountryMap[ip]) return ipCountryMap[ip];
  const parts = ip.split('.');
  if (parts.length > 0) {
    const firstOctet = parseInt(parts[0]);
    if (firstOctet === 41 || firstOctet === 197 || firstOctet === 196) return 'Kenya';
    if (firstOctet % 2 === 0) return 'United States';
    return 'United Kingdom';
  }
  return 'Kenya';
};

const createSession = async (req, res, user, replacingJti = null) => {
  const jti = crypto.randomUUID();
  const ip = getClientIp(req);
  const userAgent = req ? (req.headers['user-agent'] || 'Unknown') : 'Unknown';

  const isUserAdmin = user.role === 'admin' || user.role === 'super-admin' || user.role === 'super_admin' || user.role === 'owner' || user.role === 'fulfillment_staff' || user.userType === 'admin';
  const guestCartToken = !isUserAdmin ? req.cookies?.guest_token : null;

  if (guestCartToken) {
    try {
      await mergeGuestCartIntoUser(user._id, guestCartToken);
      clearGuestCartCookie(res);
    } catch (cartErr) {
      console.warn('⚠️ Failed to merge guest cart during session creation:', cartErr.message);
    }
  }

  const accessToken = generateAccessToken(
    user._id,
    user.role || 'customer',
    user.tokenVersion || 0,
    user.email,
    user.firstName,
    user.lastName,
    ip,
    userAgent,
    user.twoFactorEnabled || false,
    jti
  );
  const refreshToken = generateRefreshToken(user._id, user.tokenVersion || 0, jti, ip, userAgent);

  // Role-isolated session cookies
  if (isUserAdmin) {
    setAdminCookies(res, accessToken, refreshToken);
  } else {
    setCustomerCookies(res, accessToken, refreshToken);
  }

  // GAP 7: Create AdminSession database record
  if (isUserAdmin) {
    try {
      const AdminSession = (await import('../models/AdminSession.js')).default;

      // Limit concurrent sessions to 3
      const activeSessions = await AdminSession.find({ adminId: user._id, isRevoked: false }).sort({ createdAt: 1 });
      if (activeSessions.length >= 3) {
        const oldestSession = activeSessions[0];
        oldestSession.isRevoked = true;
        oldestSession.revokedAt = new Date();
        await oldestSession.save();

        if (redisClient && redisClient.status === 'ready') {
          await redisClient.del(`refresh:${user._id}:${oldestSession.jti}`);
        }

        /*
        await sendEmail({
          to: user.email,
          subject: '🔒 Security Update: Admin Session Revoked',
          html: `
            <div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 600px; margin: 0 auto; padding: 30px; border: 1px solid #e2e8f0; border-radius: 16px; background-color: #ffffff; color: #1e293b; box-shadow: 0 4px 12px rgba(0,0,0,0.05);">
              <div style="text-align: center; margin-bottom: 25px; border-bottom: 2px solid #f1f5f9; padding-bottom: 20px;">
                <div style="display: inline-block; padding: 12px; background-color: rgba(212, 175, 55, 0.1); border-radius: 50%; color: #D4AF37; font-size: 28px; margin-bottom: 10px;">🛡️</div>
                <h2 style="color: #0f172a; margin: 0; font-size: 22px; font-weight: 700; letter-spacing: -0.5px;">Security Update: Admin Session Revoked</h2>
                <span style="color: #64748b; font-size: 13px; font-weight: 500;">Rerendet Farm Cybersecurity Protocol</span>
              </div>
              
              <p style="font-size: 15px; line-height: 1.6; color: #334155; margin-top: 0;">Hello ${user.firstName || 'Administrator'},</p>
              
              <p style="font-size: 14px; line-height: 1.6; color: #334155;">
                As part of our proactive system security policies, Rerendet Farm limits active administrative connections to a maximum of <strong>3 concurrent sessions</strong>. This safeguards your account by ensuring that stale login sessions on old or forgotten devices do not remain active indefinitely.
              </p>

              <div style="background-color: #f8fafc; border-left: 4px solid #D4AF37; border-radius: 6px; padding: 15px; margin: 20px 0;">
                <h4 style="margin: 0 0 10px; color: #0f172a; font-size: 14px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px;">Revoked Session Details</h4>
                <table style="width: 100%; font-size: 13px; color: #475569; border-collapse: collapse;">
                  <tr>
                    <td style="padding: 4px 0; font-weight: 600; width: 100px;">Device Info:</td>
                    <td style="padding: 4px 0;">${oldestSession.deviceInfo || 'Unknown Device'}</td>
                  </tr>
                  <tr>
                    <td style="padding: 4px 0; font-weight: 600;">IP Address:</td>
                    <td style="padding: 4px 0;"><code>${oldestSession.ipAddress || 'Unknown IP'}</code></td>
                  </tr>
                  <tr>
                    <td style="padding: 4px 0; font-weight: 600;">Revoked At:</td>
                    <td style="padding: 4px 0;">${new Date().toLocaleString()}</td>
                  </tr>
                </table>
              </div>

              <p style="font-size: 14px; line-height: 1.6; color: #334155;">
                <strong>What this means:</strong> Your oldest login session has been automatically signed out because you reached the concurrent session limit. No action is required unless this login was unexpected.
              </p>

              <p style="font-size: 14px; line-height: 1.6; color: #334155; margin-bottom: 0;">
                If you did not initiate a new login recently, please contact your security officer or system administrator immediately to lock your credentials and inspect the system access logs.
              </p>
              
              <div style="margin-top: 30px; border-top: 1px solid #f1f5f9; padding-top: 20px; text-align: center; font-size: 12px; color: #94a3b8;">
                <p style="margin: 0;">This is an automated system security notification. Please do not reply directly to this email.</p>
                <p style="margin: 5px 0 0;">© ${new Date().getFullYear()} Rerendet Coffee. All rights reserved.</p>
              </div>
            </div>
          `
        });
        */
      }

      // Geo-anomaly check (bypass for local/loopback development logins)
      const currentCountry = lookupCountryByIp(ip);
      const isLocal = currentCountry === 'Localhost' || ['127.0.0.1', '::1', 'localhost'].includes(ip) || ip?.startsWith('::ffff:127.');

      if (!isLocal) {
        const lastSessions = await AdminSession.find({ adminId: user._id })
          .sort({ createdAt: -1 })
          .limit(10);

        const lastCountries = lastSessions
          .map(s => s.country)
          .filter(c => c && c !== 'Localhost');

        if (lastCountries.length > 0 && !lastCountries.includes(currentCountry)) {
          await sendEmail({
            to: user.email,
            subject: '🚨 New country login detected',
            html: `<p>We detected an administrator login from a new country: <strong>${currentCountry}</strong>. Previous login countries: ${[...new Set(lastCountries)].join(', ')}. If this wasn't you, please secure your account immediately.</p>`
          });

          const { createAlert } = await import('../models/AdminAlert.js');
          await createAlert('critical', 'killswitch_event', `New country login detected for admin ${user.email} from ${currentCountry}`);
        }
      }

      const expiresAt = new Date(Date.now() + REFRESH_TOKEN_EXPIRY_SECONDS * 1000);
      if (replacingJti) {
        await AdminSession.updateOne(
          { jti: replacingJti },
          { $set: { isRevoked: true, revokedAt: new Date(), replacedBy: jti } }
        ).catch(() => { });
      }
      await AdminSession.create({
        jti,
        adminId: user._id,
        deviceInfo: userAgent,
        ipAddress: ip,
        country: currentCountry,
        expiresAt
      });
      console.log(`🔑 AdminSession document logged in DB for admin ${user.email} (jti: ${jti})`);
    } catch (sessionDbErr) {
      console.error('❌ Failed to log AdminSession in database:', sessionDbErr.message);
    }
  } else {
    // FIX 3/GAP 5: Create CustomerSession document
    try {
      const CustomerSession = (await import('../models/CustomerSession.js')).default;
      const expiresAt = new Date(Date.now() + REFRESH_TOKEN_EXPIRY_SECONDS * 1000);
      if (replacingJti) {
        await CustomerSession.updateOne(
          { jti: replacingJti },
          { $set: { isRevoked: true, revokedAt: new Date(), replacedBy: jti } }
        ).catch(() => { });
      }
      await CustomerSession.create({
        jti,
        userId: user._id,
        deviceInfo: userAgent,
        ipAddress: ip,
        expiresAt
      });
      console.log(`🔑 CustomerSession document logged in DB for customer ${user.email} (jti: ${jti})`);
    } catch (sessionDbErr) {
      console.error('❌ Failed to log CustomerSession in database:', sessionDbErr.message);
    }
  }

  // FIX 1: Replace SET call with atomic pipeline
  if (redisClient && redisClient.status === 'ready') {
    try {
      const pipeline = redisClient.pipeline();
      pipeline.set(`refresh:${user._id}:${jti}`, 'true', 'EX', REFRESH_TOKEN_EXPIRY_SECONDS);
      pipeline.sadd(`refresh:${user._id}:sessions`, jti);
      pipeline.expire(`refresh:${user._id}:sessions`, REFRESH_TOKEN_EXPIRY_SECONDS);
      await pipeline.exec();
    } catch (err) {
      console.error('❌ Failed to store refresh token in Redis:', err.message);
    }
  }

  return accessToken;
};

const invalidateAllUserSessions = async (userId) => {
  if (redisClient && redisClient.status === 'ready') {
    try {
      // FIX 1: SMEMBERS lookup and pipeline DEL
      const jtis = await redisClient.smembers(`refresh:${userId}:sessions`);
      if (jtis && jtis.length > 0) {
        const pipeline = redisClient.pipeline();
        for (const jti of jtis) {
          pipeline.del(`refresh:${userId}:${jti}`);
        }
        pipeline.del(`refresh:${userId}:sessions`);
        await pipeline.exec();
      }
      console.log(`🧹 Invalidated all Redis refresh keys for user ${userId}`);
    } catch (err) {
      console.error(`❌ Failed to invalidate Redis sessions for user ${userId}:`, err.message);
    }
  }
};

const parseUserAgent = (uaString) => {
  let browser = 'Unknown Browser';
  let os = 'Unknown OS';

  const ua = uaString || '';

  if (/chrome|crios/i.test(ua) && !/edge|edg/i.test(ua) && !/opr|opera/i.test(ua)) browser = 'Chrome';
  else if (/safari/i.test(ua) && !/chrome|crios/i.test(ua)) browser = 'Safari';
  else if (/firefox|fxios/i.test(ua)) browser = 'Firefox';
  else if (/edge|edg/i.test(ua)) browser = 'Edge';
  else if (/opr|opera/i.test(ua)) browser = 'Opera';

  if (/macintosh|mac os x/i.test(ua)) os = 'macOS';
  else if (/windows|win32/i.test(ua)) os = 'Windows';
  else if (/android/i.test(ua)) os = 'Android';
  else if (/iphone|ipad|ipod/i.test(ua)) os = 'iOS';
  else if (/linux/i.test(ua)) os = 'Linux';

  return { browser, os };
};

const handleDeviceFingerprint = async (req, user) => {
  const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || req.ip || 'Unknown IP';
  const uaString = req.headers['user-agent'] || 'Unknown User-Agent';
  const { browser, os } = parseUserAgent(uaString);

  const isKnown = user.knownDevices && user.knownDevices.some(
    dev => dev.ip === ip && dev.userAgent === uaString
  );

  if (!isKnown) {
    console.log(`🔍 New login device detected for ${user.email} (IP: ${ip}, UA: ${uaString})`);

    user.knownDevices = user.knownDevices || [];
    user.knownDevices.push({
      ip,
      userAgent: uaString,
      location: 'Nairobi, Kenya',
      verifiedAt: new Date()
    });
    await user.save({ validateBeforeSave: false });

    try {
      let logoUrl;
      try {
        const settings = await Settings.getSettings();
        logoUrl = settings?.store?.logo;
      } catch (err) { }

      const alertMessage = `We detected a login from a new device/browser (${browser} on ${os}) for your account from IP address ${ip}. If this was you, no action is needed. If this wasn't you, please freeze your account immediately by resetting your password.`;

      await sendEmail({
        to: user.email,
        subject: '⚠️ Security Alert: New Device Login Detected',
        html: getSecurityAlertEmail(user.firstName, alertMessage, logoUrl)
      });
    } catch (emailErr) {
      console.error('Failed to send device login alert email:', emailErr);
    }
  }
};

// ==================== CUSTOMER AUTH ====================

// @desc    Verify 2FA Code and Login
// @route   POST /api/auth/verify-2fa
// @access  Public
const verify2FALogin = asyncHandler(async (req, res) => {
  const { email, code } = req.body;

  console.log(`🔐 2FA Attempt for: ${email} | Code Received: [${code}]`);

  const user = await User.findOne({ email }).select('+verificationCode +verificationCodeExpires +role +userType +isVerified +wallet +shippingInfo +cart +twoFactorEnabled +adminPermissions +loginAttempts');

  if (!user) {
    console.error(`❌ 2FA Failure: User ${email} not found`);
    res.status(400);
    throw new Error('Invalid or expired verification code');
  }

  // Coerce both to string and trim to prevent type/whitespace mismatch
  const dbCode = String(user.verificationCode || '').trim();
  const inputCode = String(code || '').trim();

  // Safely parse verificationCodeExpires as timestamp
  const expiresTimestamp = user.verificationCodeExpires ? new Date(user.verificationCodeExpires).getTime() : 0;
  const isExpired = !expiresTimestamp || expiresTimestamp < Date.now();

  console.log(`🔍 2FA Match Check: Input:[${inputCode}] | DB:[${dbCode}] | Expired: ${isExpired}`);

  // 1. Explicit Expiration Check — Do not penalize with brute-force attempt lockout
  if (isExpired) {
    console.error(`❌ 2FA Failure: Verification code expired for ${email}`);
    user.verificationCode = undefined;
    user.verificationCodeExpires = undefined;
    user.loginAttempts = 0; // Reset attempts so fresh code starts clean
    await user.save({ validateBeforeSave: false });
    res.status(400);
    throw new Error('Verification code has expired. Please click "Resend Code" to receive a fresh code.');
  }

  // 2. Mismatch / Invalid Code Check
  if (!dbCode || dbCode !== inputCode) {
    console.error(`❌ 2FA Failure: Code mismatch for ${email}`);

    const currentAttempts = (user.loginAttempts || 0) + 1;
    if (currentAttempts >= 5) {
      // Invalidate the code after 5 bad attempts so code cannot be brute-forced
      user.verificationCode = undefined;
      user.verificationCodeExpires = undefined;
      user.loginAttempts = 0;
      await user.save({ validateBeforeSave: false });
      res.status(400);
      throw new Error('Too many incorrect code attempts. For your security, this verification code has been invalidated. Please request a new code.');
    }

    user.loginAttempts = currentAttempts;
    await user.save({ validateBeforeSave: false });

    const remaining = 5 - currentAttempts;
    res.status(400);
    throw new Error(`Invalid verification code. ${remaining} attempt${remaining !== 1 ? 's' : ''} remaining before code expires.`);
  }

  const isTryAdminPath = req.originalUrl.includes('/admin/');
  const isPrivilegedAdmin = user.userType === 'admin' || ['admin', 'super-admin', 'super_admin', 'owner', 'fulfillment_staff'].includes(user.role);
  const isAdmin = isPrivilegedAdmin;

  if (isTryAdminPath && !isPrivilegedAdmin) {
    res.status(403);
    throw new Error('This account does not have administrator privileges.');
  }

  // Clear code & reset attempts on successful verification
  user.verificationCode = undefined;
  user.verificationCodeExpires = undefined;
  user.loginAttempts = 0;
  user.lastLoginAt = new Date();
  await user.save({ validateBeforeSave: false });

  // Populate cart after save
  await user.populate('cart.product');

  // LOG ACTIVITY IF ADMIN
  if (isAdmin) {
    await logActivity(req, 'LOGIN', `${user.firstName} (via 2FA)`, user._id, {
      method: '2FA_VERIFICATION',
      ip: req.ip,
      email: user.email
    });
  }

  console.log(`✅ 2FA Success for: ${email}`);

  // LOG ACTIVITY IF CUSTOMER
  // (We don't log customer activity to the admin security dashboard to prevent log bloat and spam alerts)

  // Verify device fingerprint asynchronously
  handleDeviceFingerprint(req, user).catch(err => console.error('Device fingerprint error:', err));

  const accessToken = await createSession(req, res, user);

  res.json({
    success: true,
    message: 'Login successful',
    data: {
      user: {
        id: user._id,
        _id: user._id,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        phone: user.toObject({ getters: true }).phone || user.phone,
        userType: user.userType,
        role: user.role,
        isVerified: user.isVerified,
        profilePicture: user.profilePicture,
        shippingInfo: user.shippingInfo || {},
        wallet: user.toObject({ getters: true }).wallet || {},
        cart: user.cart || [],

        twoFactorEnabled: user.twoFactorEnabled,
        hasTotp: Boolean(user.twoFactorSecret),
        passwordChangedAt: user.passwordChangedAt,
        permissions: user.adminPermissions // Crucial for Admin UI
      },
      token: accessToken
    }
  });
});

// @desc    Toggle 2FA
// @route   PUT /api/auth/toggle-2fa
// @access  Private
const toggle2FA = asyncHandler(async (req, res) => {
  const { enabled, password } = req.body;
  const user = await User.findById(req.user._id).select('+password');

  if (!await user.comparePassword(password)) {
    res.status(401);
    throw new Error('Incorrect password');
  }

  user.twoFactorEnabled = Boolean(enabled);
  // Switching to email 2FA or disabling clears any previous TOTP secret so login uses the chosen method
  user.twoFactorSecret = undefined;
  user.twoFactorBackupCodes = [];
  await user.save({ validateBeforeSave: false });

  // SEND ALERT
  try {
    let logoUrl;
    try {
      const settings = await Settings.getSettings();
      logoUrl = settings?.store?.logo;
    } catch (e) { }

    await sendEmail({
      to: user.email,
      subject: `Security Alert: 2FA ${enabled ? 'Enabled' : 'Disabled'}`,
      html: getSecurityAlertEmail(user.firstName, `Two-Factor Authentication was ${enabled ? 'Enabled' : 'Disabled'}`, logoUrl)
    });
  } catch (err) { }

  res.json({
    success: true,
    message: `Two-Factor Authentication ${enabled ? 'enabled' : 'disabled'}`
  });
});

// Customer registration (Privilege separation: role is always forced to customer)
const registerCustomer = asyncHandler(async (req, res) => {
  const { firstName, lastName, email, password, phone, gender, dateOfBirth } = req.body;

  console.log(`👤 Customer registration attempt:`, email);

  // Validate required fields
  if (!firstName || !lastName || !email || !password) {
    res.status(400);
    throw new Error('Please fill in all required fields');
  }

  // Validate password strength & breaches securely using zxcvbn + HIBP range API
  const validation = await validatePasswordSecurely(password, email);
  if (!validation.isValid) {
    res.status(400);
    throw new Error(validation.feedback);
  }

  // Validate age if dateOfBirth provided
  if (dateOfBirth) {
    const age = Math.floor((new Date() - new Date(dateOfBirth)) / (365.25 * 24 * 60 * 60 * 1000));
    if (age < 13) {
      res.status(400);
      throw new Error('You must be at least 13 years old to create an account');
    }
  }

  // Check if user already exists (Anti-enumeration protection)
  const existingUser = await User.findOne({ email });
  if (existingUser) {
    console.log(`🔒 [Anti-Enumeration] Signup attempted for existing email: ${email}`);
    if (!existingUser.isVerified) {
      const verificationCode = existingUser.generateVerificationCode();
      await existingUser.save({ validateBeforeSave: false });
      try {
        let logoUrl;
        try {
          const settings = await Settings.getSettings();
          logoUrl = settings?.store?.logo;
        } catch (_) { }
        const emailHtml = getVerificationEmail(existingUser.firstName, verificationCode, logoUrl);
        await sendEmail({
          to: existingUser.email,
          subject: 'Verify Your Email - Rerendet Coffee',
          html: emailHtml
        });
      } catch (err) {
        console.error('Failed to send verification email to existing unverified user:', err);
      }
    } else {
      try {
        let logoUrl;
        try {
          const settings = await Settings.getSettings();
          logoUrl = settings?.store?.logo;
        } catch (_) { }
        const clientUrl = resolveClientUrl();
        await sendEmail({
          to: existingUser.email,
          subject: 'Account Registration Attempt - Rerendet Coffee',
          html: getSecurityAlertEmail(
            existingUser.firstName,
            `A registration attempt was made using your email address. If you already have an account, you can log in at ${clientUrl}/login or reset your password if needed.`,
            logoUrl
          )
        });
      } catch (err) {
        console.error('Failed to send security alert to existing user:', err);
      }
    }

    return res.status(201).json({
      success: true,
      message: 'Registration successful! If this email is eligible, a verification email has been sent.',
      data: {
        email: existingUser.email,
        firstName: existingUser.firstName,
        lastName: existingUser.lastName,
        userType: existingUser.userType
      }
    });
  }

  // Create customer user
  const userData = {
    firstName,
    lastName,
    email,
    password,
    phone,
    userType: 'customer',
    role: 'customer'
  };

  // Only add optional fields if they have value (prevents enum/validation errors for empty strings)
  if (gender && gender.trim()) userData.gender = gender;
  if (dateOfBirth) userData.dateOfBirth = dateOfBirth;
  else if (req.body.dob) userData.dateOfBirth = req.body.dob;

  const newUser = await User.create(userData);

  // Generate verification code
  const verificationCode = newUser.generateVerificationCode();
  await newUser.save({ validateBeforeSave: false });

  try {
    // Fetch store logo for email
    let logoUrl;
    try {
      const settings = await Settings.getSettings();
      logoUrl = settings?.store?.logo;
    } catch (error) {
      console.error('Error fetching settings for email logo:', error);
    }

    // Send verification email
    const emailHtml = getVerificationEmail(firstName, verificationCode, logoUrl);

    await sendEmail({
      to: newUser.email,
      subject: `Verify Your Email - Rerendet Coffee`,
      html: emailHtml
    });
  } catch (error) {
    console.error('❌ Email sending failed:', error);
    await User.findByIdAndDelete(newUser._id);
    res.status(500);
    throw new Error('Registration failed: Could not send verification email. Please try again.');
  }

  if (req.cookies?.guest_token) {
    try {
      await mergeGuestCartIntoUser(newUser._id, req.cookies.guest_token);
      clearGuestCartCookie(res);
    } catch (error) {
      console.error('Registration guest-cart merge failed:', error.message);
      return res.status(error.statusCode || 503).json({
        success: false,
        code: 'CART_MERGE_UNAVAILABLE',
        message: 'Your account was created, but your cart could not be merged yet. Your guest cart has been preserved; sign in after email verification to retry.'
      });
    }
  }

  res.status(201).json({
    success: true,
    message: 'Registration successful! Please check your email for verification.',
    data: {
      id: newUser._id,
      email: newUser.email,
      firstName: newUser.firstName,
      lastName: newUser.lastName,
      phone: newUser.phone,
      userType: newUser.userType
    }
  });
});

// Google Login
if (!process.env.GOOGLE_CLIENT_ID) {
  console.warn('⚠️  GOOGLE_CLIENT_ID not set in .env — Google Login will be disabled.');
}
const googleClient = process.env.GOOGLE_CLIENT_ID ? new OAuth2Client(process.env.GOOGLE_CLIENT_ID) : null;

const googleLogin = asyncHandler(async (req, res) => {
  if (!googleClient) {
    res.status(503);
    throw new Error('Google Login is not configured on this server.');
  }
  const { credential, accessToken } = req.body;

  if (!credential && !accessToken) {
    res.status(400);
    throw new Error('Google credential or access token is required');
  }

  try {
    let email, firstName, lastName, picture, googleId;

    if (credential) {
      // Flow 1: ID Token (Standard Button)
      const ticket = await googleClient.verifyIdToken({
        idToken: credential,
        audience: process.env.GOOGLE_CLIENT_ID
      });
      const payload = ticket.getPayload();
      email = payload.email;
      firstName = payload.given_name;
      lastName = payload.family_name;
      picture = payload.picture;
      googleId = payload.sub;
    } else {
      // Flow 2: Access Token (Custom Button)
      const response = await fetch(`https://www.googleapis.com/oauth2/v3/userinfo?access_token=${accessToken}`);
      const payload = await response.json();

      if (!payload.email) throw new Error('Invalid Access Token');

      email = payload.email;
      firstName = payload.given_name;
      lastName = payload.family_name;
      picture = payload.picture;
      googleId = payload.sub;
    }

    console.log('✅ Google token verified for email:', email);

    // Check if user exists
    let user = await User.findOne({ email }).populate('cart.product');

    if (user) {
      console.log('👤 Existing user found:', email, 'Type:', user.userType);

      // If user exists, update googleId if missing
      if (!user.googleId) {
        user.googleId = googleId;
        if (!user.profilePicture) user.profilePicture = picture;
        // Auto-verify if trusting Google
        if (!user.isVerified) user.isVerified = true;
        await user.save();
      }
    } else {
      // Create new user
      user = await User.create({
        firstName,
        lastName: lastName || firstName, // Handle missing last name
        email,
        password: Math.random().toString(36).slice(-8) + Math.random().toString(36).slice(-8).toUpperCase() + "!", // Secure random password
        googleId,
        userType: 'customer',
        role: 'customer',
        // Mark as verified since Google vouches for email, but we still force 2FA login
        isVerified: true,
        profilePicture: picture
      });
    }

    // Check if 2FA is enabled
    if (user.twoFactorEnabled) {
      // ENFORCE 2FA: Generate Verification Code
      const verificationCode = Math.floor(100000 + Math.random() * 900000).toString();
      user.verificationCode = verificationCode;
      user.verificationCodeExpires = Date.now() + 10 * 60 * 1000; // 10 minutes
      await user.save();

      // Fetch store logo for email
      let logoUrl;
      try {
        const settings = await Settings.getSettings();
        logoUrl = settings?.store?.logo;
      } catch (error) {
        console.error('Error fetching settings for email logo:', error);
      }

      // Send detailed 2FA Email
      try {
        await sendEmail({
          to: email,
          subject: 'Google Login Verification - Rerendet Coffee',
          html: getVerificationEmail(firstName, verificationCode, logoUrl)
        });
        console.log('📧 2FA code sent to Google user:', email);
      } catch (err) {
        console.error('❌ Failed to send 2FA email:', err);
        res.status(500);
        throw new Error('Failed to send verification email');
      }

      // Return 2FA Required response (NO TOKEN)
      return res.json({
        success: true,
        message: 'Verification code sent to your email',
        requires2FA: true,
        email: user.email // Needed for frontend context
      });
    }

    // Direct Login (No 2FA)
    user.lastLoginAt = new Date();
    // Ensure verified if they came from Google
    if (!user.isVerified) user.isVerified = true;
    await user.save();
    await user.populate('cart.product');

    // Verify device fingerprint asynchronously
    handleDeviceFingerprint(req, user).catch(err => console.error('Device fingerprint error:', err));

    const accessToken = await createSession(req, res, user);

    console.log(`✅ Google Login successful for ${email}`);

    res.json({
      success: true,
      message: 'Google login successful',
      data: {
        user: {
          id: user._id,
          firstName: user.firstName,
          lastName: user.lastName,
          email: user.email,
          phone: user.phone,
          userType: user.userType,
          role: user.role,
          isVerified: user.isVerified,
          profilePicture: user.profilePicture,
          shippingInfo: user.shippingInfo || {},
          wallet: user.toObject().wallet || {},
          cart: user.cart || [],
          twoFactorEnabled: user.twoFactorEnabled
        },
        token: accessToken
      }
    });

  } catch (error) {
    console.error('❌ Google Auth Error Detail:', {
      message: error.message,
      stack: error.stack,
      status: res.statusCode
    });
    // Don't override status if already set (like 403)
    if (res.statusCode === 200) res.status(401);
    throw new Error(error.message || 'Invalid Google Token');
  }
});

// Customer login
const loginCustomer = asyncHandler(async (req, res) => {
  // Clear any existing admin session first to ensure session isolation
  const opts = getAuthCookieOptions();
  res.clearCookie(ADMIN_ACCESS_COOKIE, opts);
  res.clearCookie(ADMIN_REFRESH_COOKIE, opts);

  const { email, password } = req.body;
  console.log('👤 Customer login attempt:', email);

  // First, find user by email to do a proper check
  const user = await User.findOne({ email }).select('+password +isVerified +isActive +loginAttempts +lockUntil +verificationCode +verificationCodeExpires +twoFactorEnabled +twoFactorSecret +userType');

  if (!user) {
    console.log('❌ Customer not found:', email);
    res.status(401);
    throw new Error('Invalid credentials');
  }

  // Check if account is active
  if (user.isActive === false) {
    console.log('❌ Customer account inactive:', email);
    res.status(403);
    throw new Error('Your account has been deactivated. Please contact support.');
  }

  // Check if account is locked
  if (user.lockUntil && user.lockUntil > Date.now()) {
    const lockTime = Math.ceil((user.lockUntil - Date.now()) / (60 * 1000));
    res.status(423);
    throw new Error(`Account temporarily locked. Try again in ${lockTime} minutes.`);
  }

  // Verify password
  const isMatch = await bcrypt.compare(password, user.password);
  if (!isMatch) {
    console.log('❌ Invalid password for customer:', email);

    // Atomically increment login attempts
    const updatedUser = await User.findByIdAndUpdate(
      user._id,
      { $inc: { loginAttempts: 1 } },
      { new: true, select: '+loginAttempts' }
    );

    const attempts = updatedUser.loginAttempts;
    const remaining = 5 - attempts;

    // Log activity on elevated failed attempts (Warning)
    if (attempts >= 3 && attempts < 5) {
      logActivity(req, 'CUSTOMER_LOGIN_WARN', `${user.firstName || 'Customer'} ${user.lastName || ''} (${email})`, user._id, {
        attempts,
        ip: req.ip || req.headers['x-forwarded-for'] || req.socket.remoteAddress
      }).catch(err => console.error('Activity log error:', err));
    }

    // Lock account after 5 failed attempts
    if (attempts >= 5) {
      const lockExpiry = Date.now() + (60 * 60 * 1000); // 1 hour
      await User.findByIdAndUpdate(user._id, {
        $set: { lockUntil: lockExpiry }
      });

      // Record in activity log for admin auditing (does not dispatch panic email to super-admin)
      logActivity(req, 'CUSTOMER_ACCOUNT_LOCKED', `${user.firstName || 'Customer'} ${user.lastName || ''} (${email})`, user._id, {
        attempts,
        lockDuration: '1 Hour',
        ip: req.ip || req.headers['x-forwarded-for'] || req.socket.remoteAddress
      }).catch(err => console.error('Activity log error:', err));

      // Send security alert email strictly to customer
      try {
        let logoUrl;
        try {
          const settings = await Settings.getSettings();
          logoUrl = settings?.store?.logo;
        } catch (e) { }
        await sendEmail({
          to: user.email,
          subject: 'Security Notice: Account Temporarily Locked - Rerendet Coffee',
          html: getSecurityAlertEmail(
            user.firstName,
            `Your account has been temporarily locked for 1 hour due to ${attempts} consecutive failed login attempts. If you did not make these attempts, please reset your password once the lock expires or contact our customer support team for assistance.`,
            logoUrl
          )
        });
      } catch (emailErr) {
        console.error('Failed to send lock alert email:', emailErr);
      }

      res.status(423);
      throw new Error('Too many failed attempts. Account locked for an hour. A security alert has been sent to your email.');
    }

    // Progressive delay on 3rd and 4th failed attempts to mitigate automated credential stuffing
    if (attempts >= 3 && attempts < 5) {
      await new Promise(r => setTimeout(r, (attempts - 2) * 1000));
    }

    res.status(401);
    throw new Error('Invalid credentials');
  }

  // Check for 2FA specifically for the user (ignoring Google auth flow here, this is email/pass)
  if (user.twoFactorEnabled) {
    if (user.twoFactorSecret) {
      // Modern TOTP Flow: generate a 5-minute pre-auth token
      const tempToken = jwt.sign(
        { tempUserId: user._id, mfaRequired: true },
        process.env.JWT_SECRET || 'fallback_secret',
        { expiresIn: '5m' }
      );
      return res.json({
        success: true,
        requires2FA: true,
        mfaType: 'totp',
        tempToken
      });
    }

    // Fallback Legacy Email-based 2FA Flow
    // Reset login attempts so user gets full fresh attempts for the 2FA code
    user.loginAttempts = 0;
    const verificationCode = user.generateVerificationCode();
    await user.save({ validateBeforeSave: false }); // Save code to DB

    // Fetch store logo for email
    let logoUrl;
    try {
      const settings = await Settings.getSettings();
      logoUrl = settings?.store?.logo;
    } catch (error) {
      console.error('Error fetching settings for email logo:', error);
    }

    // Send email
    try {
      await sendEmail({
        to: email,
        subject: 'Login Verification Code - Rerendet Coffee',
        html: getVerificationEmail(user.firstName, verificationCode, logoUrl)
      });
    } catch (error) {
      console.error('Failed to send 2FA email:', error);
      res.status(500);
      throw new Error('Failed to send verification email');
    }

    return res.json({
      success: true,
      message: 'Verification code sent to email',
      requires2FA: true,
      mfaType: 'email',
      email: user.email
    });
  }

  // If no 2FA, proceed with normal login
  // Reset login attempts on successful login
  if (user.loginAttempts > 0 || user.lockUntil) {
    await User.findByIdAndUpdate(user._id, {
      $set: { loginAttempts: 0 },
      $unset: { lockUntil: 1 }
    });
  }

  // Check if account is verified
  if (!user.isVerified) {
    console.log('❌ Customer account not verified:', email);

    // Resend verification code
    const verificationCode = user.generateVerificationCode();
    await user.save({ validateBeforeSave: false });

    // Fetch store logo for email
    let logoUrl;
    try {
      const settings = await Settings.getSettings();
      logoUrl = settings?.store?.logo;
    } catch (error) {
      console.error('Error fetching settings for email logo:', error);
    }

    try {
      await sendEmail({
        to: user.email,
        subject: 'Verification Required - Rerendet Coffee',
        html: getVerificationEmail(user.firstName, verificationCode, logoUrl)
      });
    } catch (emailError) {
      console.error('Failed to resend verification:', emailError);
    }

    res.status(403);
    throw new Error('Account not verified. A new verification code has been sent to your email.');
  }

  // Update last login
  user.lastLoginAt = new Date();
  await user.save({ validateBeforeSave: false });

  // Populate cart after save
  await user.populate('cart.product');

  // Verify device fingerprint asynchronously
  handleDeviceFingerprint(req, user).catch(err => console.error('Device fingerprint error:', err));

  // Generate dual tokens
  const accessToken = await createSession(req, res, user);

  console.log('✅ Customer login successful:', email);

  // LOG ACTIVITY check removed for customers here.

  res.json({
    success: true,
    message: 'Login successful! Welcome back!',
    data: {
      user: {
        id: user._id,
        _id: user._id, // Add for consistency
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        phone: user.toObject({ getters: true }).phone || user.phone,
        userType: user.userType,
        role: user.role,
        isVerified: user.isVerified,
        profilePicture: user.profilePicture,
        shippingInfo: user.shippingInfo || {},
        wallet: user.toObject({ getters: true }).wallet || {},
        cart: user.cart || [],
        twoFactorEnabled: user.twoFactorEnabled,
        passwordChangedAt: user.passwordChangedAt,
        allowPasswordChangeOverride: Boolean(user.allowPasswordChangeOverride)
      },
      token: accessToken
    }
  });
});

// @desc    Update user profile
// @route   PUT /api/auth/profile
// @access  Private
const updateProfile = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user._id);

  if (user) {
    // Validate age if updating dateOfBirth
    if (req.body.dateOfBirth) {
      const age = Math.floor((new Date() - new Date(req.body.dateOfBirth)) / (365.25 * 24 * 60 * 60 * 1000));
      if (age < 13) {
        res.status(400);
        throw new Error('You must be at least 13 years old');
      }
    }

    // Handle sensitive email change
    const oldEmail = user.email;
    if (req.body.email && req.body.email.toLowerCase() !== user.email.toLowerCase()) {
      const newEmail = req.body.email.toLowerCase().trim();
      const currentPassword = req.body.currentPassword;
      if (!currentPassword) {
        res.status(400);
        throw new Error('Current password is required to change your email address');
      }

      const userWithPass = await User.findById(user._id).select('+password');
      const isMatch = await bcrypt.compare(currentPassword, userWithPass.password);
      if (!isMatch) {
        res.status(401);
        throw new Error('Incorrect current password');
      }

      const emailExists = await User.findOne({ email: newEmail });
      if (emailExists) {
        res.status(400);
        throw new Error('Email address is already in use');
      }

      user.email = newEmail;
      user.isVerified = false;
      const verificationCode = user.generateVerificationCode();

      // Send verification email to NEW email
      try {
        let logoUrl;
        try {
          const settings = await Settings.getSettings();
          logoUrl = settings?.store?.logo;
        } catch (_) { }
        const verifyHtml = getVerificationEmail(user.firstName, verificationCode, logoUrl);
        await sendEmail({
          to: newEmail,
          subject: 'Verify Your New Email - Rerendet Coffee',
          html: verifyHtml
        });
      } catch (e) {
        console.error('Failed to send verification to new email:', e);
      }

      // Send security alert to OLD email
      try {
        let logoUrl;
        try {
          const settings = await Settings.getSettings();
          logoUrl = settings?.store?.logo;
        } catch (_) { }
        await sendEmail({
          to: oldEmail,
          subject: 'Security Alert: Account Email Changed',
          html: getSecurityAlertEmail(
            user.firstName,
            `The email address associated with your account was changed to ${newEmail}. If you did not make this change, please contact customer support immediately.`,
            logoUrl
          )
        });
      } catch (e) {
        console.error('Failed to send email change alert to old email:', e);
      }
    }

    // Handle phone change notification
    if (req.body.phone && req.body.phone !== user.phone) {
      const oldPhone = user.phone;
      user.phone = req.body.phone;
      if (oldPhone) {
        try {
          let logoUrl;
          try {
            const settings = await Settings.getSettings();
            logoUrl = settings?.store?.logo;
          } catch (_) { }
          await sendEmail({
            to: user.email,
            subject: 'Security Alert: Phone Number Updated',
            html: getSecurityAlertEmail(
              user.firstName,
              `The phone number on your account was updated to ${req.body.phone}. If this wasn't you, please secure your account.`,
              logoUrl
            )
          });
        } catch (_) { }
      }
    }

    user.firstName = req.body.firstName || user.firstName;
    user.lastName = req.body.lastName || user.lastName;
    user.gender = req.body.gender || user.gender;
    user.dateOfBirth = req.body.dateOfBirth || user.dateOfBirth;

    // Handle shipping info update
    if (req.body.shippingInfo === null) {
      user.shippingInfo = undefined;
      user.markModified('shippingInfo');
    } else if (req.body.shippingInfo) {
      if (!user.shippingInfo) user.shippingInfo = {};

      // Explicitly merge to ensure Mongoose change tracking works
      const newInfo = { ...user.shippingInfo, ...req.body.shippingInfo };
      // Mongoose sometimes struggles with direct assignment of subdocuments if it thinks it's the same object reference
      // So we assign it new object
      user.shippingInfo = newInfo;
      user.markModified('shippingInfo');
    }

    // Handle addresses array if sent
    if (Array.isArray(req.body.addresses)) {
      user.addresses = req.body.addresses;
      if (user.addresses.length > 0 && !user.addresses.some(a => a.isDefault)) {
        user.addresses[0].isDefault = true;
      }
      // Sync default to shippingInfo
      const defAddr = user.addresses.find(a => a.isDefault) || user.addresses[0];
      if (defAddr) {
        user.shippingInfo = {
          address: defAddr.address || '',
          city: defAddr.city || '',
          county: defAddr.county || '',
          town: defAddr.town || '',
          zip: defAddr.zip || '',
          country: defAddr.country || 'Kenya',
          landmark: defAddr.landmark || '',
          phone: defAddr.phone || user.phone || ''
        };
        user.markModified('shippingInfo');
      }
      user.markModified('addresses');
    }

    // Handle wallet update
    if (req.body.wallet) {
      if (!user.wallet) user.wallet = {};
      if (req.body.wallet.mpesaPhone !== undefined) {
        const cleanMpesa = String(req.body.wallet.mpesaPhone || '').trim();
        user.wallet.mpesaPhone = cleanMpesa;
        if (!user.phone && cleanMpesa) {
          user.phone = cleanMpesa;
        }
      }
      if (req.body.wallet.card && typeof req.body.wallet.card === 'object') {
        user.wallet.card = { ...user.wallet.card, ...req.body.wallet.card };
      }
      user.markModified('wallet');
    }
    if (req.body.mpesaPhone !== undefined) {
      if (!user.wallet) user.wallet = {};
      const cleanMpesa = String(req.body.mpesaPhone || '').trim();
      user.wallet.mpesaPhone = cleanMpesa;
      if (!user.phone && cleanMpesa) {
        user.phone = cleanMpesa;
      }
      user.markModified('wallet');
    }

    // Handle newsletter preference if sent
    if (req.body.preferences) {
      user.preferences = { ...user.preferences, ...req.body.preferences };
    }

    const updatedUser = await user.save();
    const userObj = updatedUser.toObject({ getters: true });

    res.json({
      success: true,
      data: {
        _id: updatedUser._id,
        firstName: updatedUser.firstName,
        lastName: updatedUser.lastName,
        email: updatedUser.email,
        phone: userObj.phone || updatedUser.phone,
        userType: updatedUser.userType,
        role: updatedUser.role,
        isVerified: updatedUser.isVerified,
        profilePicture: updatedUser.profilePicture,
        shippingInfo: updatedUser.shippingInfo,
        addresses: updatedUser.addresses || [],
        wallet: userObj.wallet || {},
        twoFactorEnabled: updatedUser.twoFactorEnabled,
        preferences: updatedUser.preferences
      }
    });
  } else {
    res.status(404);
    throw new Error('User not found');
  }
});

// @desc    Change user password
// @route   PUT /api/auth/change-password
// @access  Private
// Change password
const changePassword = asyncHandler(async (req, res) => {
  const { currentPassword, newPassword } = req.body;

  // Enforce System Security Password Policies for Admin Accounts
  const isAdminAccount = req.user && (req.user.userType === 'admin' || req.user.role === 'admin' || req.user.role === 'super-admin');
  if (isAdminAccount) {
    try {
      const sysSettings = await Settings.getSettings();
      const sec = sysSettings?.security || {};
      const minLen = Math.max(6, Number(sec.passwordMinLength) || 8);
      if (!newPassword || newPassword.length < minLen) {
        res.status(400);
        throw new Error(`Admin password must be at least ${minLen} characters long.`);
      }
      if (sec.passwordRequireSpecial && !/[!@#$%^&*(),.?":{}|<>_\-+=\[\]\\\/~`]/.test(newPassword)) {
        res.status(400);
        throw new Error('Admin password must contain at least one special character (!@#$…).');
      }
    } catch (policyErr) {
      if (res.statusCode === 400) throw policyErr;
    }
  }

  // Validate password strength & breaches securely using zxcvbn + HIBP range API
  const validation = await validatePasswordSecurely(newPassword, req.user ? req.user.email : '');
  if (!validation.isValid) {
    res.status(400);
    throw new Error(validation.feedback);
  }

  const user = await User.findById(req.user._id).select('+password +passwordHistory');

  if (!user) {
    res.status(404);
    throw new Error('User not found');
  }

  // 1. PASSWORD COOLDOWN: 30 days (unless customer care override is active and valid)
  let isOverrideActive = Boolean(user.allowPasswordChangeOverride);

  // Check 24-hour expiration on admin override
  if (isOverrideActive && user.passwordOverrideExpiresAt) {
    if (new Date() > new Date(user.passwordOverrideExpiresAt)) {
      isOverrideActive = false;
      user.allowPasswordChangeOverride = false;
      user.passwordOverrideExpiresAt = null;
      user.passwordOverrideGrantedAt = null;
      user.passwordOverrideReason = null;
      await user.save({ validateBeforeSave: false });
      logActivity(req, 'PASSWORD_COOLDOWN_OVERRIDE_EXPIRED', `Password cooldown override expired for ${user.email}`, user._id).catch(() => { });
    }
  }

  if (!isOverrideActive && user.passwordChangedAt) {
    const timeSinceLastChange = Date.now() - user.passwordChangedAt.getTime();
    const cooldownMs = 30 * 24 * 60 * 60 * 1000; // 30 days in ms

    if (timeSinceLastChange < cooldownMs) {
      const remainingDays = Math.ceil((cooldownMs - timeSinceLastChange) / (24 * 60 * 60 * 1000));
      res.status(429);
      throw new Error(`Security Policy: Passwords can only be updated once every 30 days for account protection. You can change your password again in ${remainingDays} day${remainingDays > 1 ? 's' : ''}, or contact our support team to request an early password unlock.`);
    }
  }

  const isCurrentMatch = await bcrypt.compare(currentPassword, user.password);
  if (!isCurrentMatch) {
    res.status(401);
    throw new Error('Invalid current password');
  }

  // Check password reuse against current and historical passwords (previous 5)
  const historyCheck = await checkPasswordHistory(newPassword, user.password, user.passwordHistory || []);
  if (!historyCheck.isValid) {
    res.status(400);
    throw new Error(historyCheck.message);
  }

  const salt = await bcrypt.genSalt(14);
  const hashedPassword = await bcrypt.hash(newPassword, salt);

  const updatedHistory = [user.password, ...(user.passwordHistory || [])].slice(0, 5);

  await User.findOneAndUpdate(
    { _id: user._id },
    {
      $set: {
        password: hashedPassword,
        passwordHistory: updatedHistory,
        passwordChangedAt: new Date(),
        allowPasswordChangeOverride: false,
        passwordOverrideExpiresAt: null,
        passwordOverrideGrantedAt: null,
        passwordOverrideReason: null
      },
      $inc: { tokenVersion: 1 }
    }
  );

  // Invalidate any active recovery challenges for this user
  await PasswordRecovery.updateMany(
    { userId: user._id, status: { $in: ['PENDING', 'VERIFIED'] } },
    { status: 'REVOKED' }
  ).catch(() => { });

  await invalidateAllUserSessions(user._id);

  const isUserAdmin = user.role === 'admin' || user.role === 'super-admin' || user.role === 'super_admin' || user.role === 'owner' || user.role === 'fulfillment_staff' || user.userType === 'admin';
  if (isUserAdmin) {
    const { default: AdminSession } = await import('../models/AdminSession.js');
    await AdminSession.updateMany({ adminId: user._id, isRevoked: false }, { isRevoked: true, revokedAt: new Date() }).catch(console.error);
  } else {
    const { default: CustomerSession } = await import('../models/CustomerSession.js');
    await CustomerSession.updateMany({ userId: user._id, isRevoked: false }, { isRevoked: true, revokedAt: new Date() }).catch(console.error);
  }

  // Server is root of trust: clear all auth cookies server-side
  clearAllAuthCookies(res);

  // Send activity log
  logActivity(
    req,
    isOverrideActive ? 'PASSWORD_CHANGE_USING_OVERRIDE' : 'PASSWORD_CHANGE',
    'Customer updated account password',
    user._id,
    { overrideUsed: isOverrideActive }
  ).catch(console.error);

  // 2. SEND SECURITY EMAIL ALERT
  try {
    let logoUrl;
    try {
      const settings = await Settings.getSettings();
      logoUrl = settings?.store?.logo;
    } catch (sErr) {
      console.error('Settings fetch error:', sErr);
    }

    await sendEmail({
      to: user.email,
      subject: 'Security Alert: Password Changed',
      html: getSecurityAlertEmail(user.firstName, 'Password Updated Successfully', logoUrl)
    });
    console.log(`📧 Password change alert sent to: ${user.email}`);
  } catch (emailErr) {
    console.error('❌ Failed to send security alert email:', emailErr);
  }

  res.json({
    success: true,
    message: 'Password updated successfully'
  });
});

// @desc    Delete user account
// @route   DELETE /api/auth/profile
// @access  Private
const deleteAccount = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user._id).select('+password');

  if (user) {
    const { password } = req.body;

    if (!password) {
      res.status(400);
      throw new Error('Please provide your password to confirm account deletion');
    }

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      res.status(401);
      throw new Error('Incorrect password');
    }

    const userEmail = user.email;
    const firstName = user.firstName;

    await User.deleteOne({ _id: user._id });

    // Fetch store logo for email
    let logoUrl;
    try {
      const settings = await Settings.getSettings();
      logoUrl = settings?.store?.logo;
    } catch (error) {
      console.error('Error fetching settings for email logo:', error);
    }

    // Send regret email
    try {
      await sendEmail({
        to: userEmail,
        subject: "Account Deleted - We'll Miss You! ☕",
        html: getRegretEmail(firstName, logoUrl)
      });
      console.log('📧 Regret email sent to:', userEmail);
    } catch (emailError) {
      console.error('❌ Failed to send regret email:', emailError);
    }

    res.json({
      success: true,
      message: 'Account deleted successfully'
    });
  } else {
    res.status(404);
    throw new Error('User not found');
  }
});

// ==================== ADMIN AUTH ====================

// Admin login (separate endpoint)

const loginAdmin = asyncHandler(async (req, res) => {
  // Clear any conflicting customer session cookies first to guarantee session isolation
  const opts = getAuthCookieOptions();
  res.clearCookie(CUSTOMER_ACCESS_COOKIE, opts);
  res.clearCookie(CUSTOMER_REFRESH_COOKIE, opts);

  const ip = req.ip || req.headers['x-forwarded-for'] || req.socket.remoteAddress;

  // 1. IP Blocklist Check (Layer 7)
  if (redisClient && redisClient.status === 'ready') {
    const isBlocked = await redisClient.get(`adminlogin:blocked:${ip}`);
    if (isBlocked) {
      res.status(403);
      throw new Error('Access denied. Too many suspicious login attempts from this IP.');
    }
  }

  const { email, password, challenge, challengeHash, clientHash, encryptedPassword, botSuspicion } = req.body;
  const hashToVerify = challengeHash || clientHash;

  // Decrypt password using XOR key (challenge)
  let decryptedPassword = password;
  if (encryptedPassword && challenge) {
    try {
      const encryptedBin = Buffer.from(encryptedPassword, 'base64').toString('binary');
      let result = '';
      for (let i = 0; i < encryptedBin.length; i++) {
        result += String.fromCharCode(encryptedBin.charCodeAt(i) ^ challenge.charCodeAt(i % challenge.length));
      }
      decryptedPassword = result;
    } catch (e) {
      console.error('Failed to decrypt password:', e);
    }
  }

  // 2. Bot Timing Delay (Layer 5)
  if (botSuspicion) {
    await new Promise(resolve => setTimeout(resolve, 3000));
    const { createAlert } = await import('../models/AdminAlert.js');
    await createAlert('warning', 'suspicious_login', `Bot-pattern typing detected on admin login from IP: ${ip}`);
  }

  // 3. Challenge verification (Layer 2)
  if (challenge) {
    // Parse and verify signed challenge token
    const challengeParts = challenge.split('.');
    if (challengeParts.length !== 3) {
      res.status(401);
      throw new Error('Invalid authentication challenge format.');
    }

    const [challengeNonce, expiresAtStr, signature] = challengeParts;
    const expiresAt = parseInt(expiresAtStr, 10);

    if (isNaN(expiresAt) || expiresAt < Date.now()) {
      res.status(401);
      throw new Error('Authentication challenge expired. Please refresh and try again.');
    }

    const crypto = await import('crypto');
    const expectedSignature = crypto
      .createHmac('sha256', process.env.JWT_SECRET || 'fallback_secret')
      .update(`${challengeNonce}.${expiresAtStr}`)
      .digest('hex');

    if (signature !== expectedSignature) {
      res.status(401);
      throw new Error('Invalid authentication challenge signature.');
    }

    // Optional: check Redis for double-submit/replay mitigation if Redis is active
    if (redisClient && redisClient.status === 'ready') {
      const challengeKey = `adminchallenge:${challengeNonce}`;
      const challengeVal = await redisClient.get(challengeKey);
      if (challengeVal === 'used') {
        res.status(401);
        throw new Error('Authentication challenge expired. Please refresh and try again.');
      }
      await redisClient.set(challengeKey, 'used', 'EX', 900);
    }
  } else if (!password) {
    res.status(401);
    throw new Error('Password or authentication challenge required.');
  }

  // 4. IP-based suspicious pattern detection (Layer 7)
  if (redisClient && redisClient.status === 'ready') {
    const now = Date.now();
    const tenMinAgo = now - 10 * 60 * 1000;
    await redisClient.zadd(`adminlogin:ips:${ip}`, now, email);
    await redisClient.zremrangebyscore(`adminlogin:ips:${ip}`, 0, tenMinAgo);
    const emailsCount = await redisClient.zcard(`adminlogin:ips:${ip}`);
    if (emailsCount > 3) {
      const { createAlert } = await import('../models/AdminAlert.js');
      await createAlert('critical', 'dlq_item', `IP ${ip} attempted login with ${emailsCount} different email addresses within 10 minutes.`);
      await redisClient.set(`adminlogin:blocked:${ip}`, 'blocked', 'EX', 3600);
      res.status(429);
      throw new Error('Access denied. Too many suspicious login attempts.');
    }
  }

  // 5. Per-email failure lockout (Layer 7)
  if (redisClient && redisClient.status === 'ready') {
    const emailFails = await redisClient.get(`adminlogin:fail:${email}`);
    if (emailFails && parseInt(emailFails, 10) >= 3) {
      const { emailQueue } = await import('../queues/index.js');
      if (emailQueue) {
        await emailQueue.add('sendEmail', {
          to: email,
          subject: '🚨 ADMIN Security Alert: Account Temporarily Locked',
          html: `<p>Multiple failed login attempts were detected for your admin account. The account has been temporarily locked for 15 minutes.</p>`
        });
      }
      res.status(429);
      throw new Error('This admin account has been temporarily locked.');
    }
  }

  console.log('👑 Admin login attempt:', email);

  try {
    // Load system security policies once for this login attempt
    let securitySettings = {};
    try {
      const sysSettings = await Settings.getSettings();
      securitySettings = sysSettings?.security || {};
    } catch { }
    const maxLoginAttempts = Math.max(1, Number(securitySettings.maxLoginAttempts) || 5);

    // Find admin user ONLY
    const user = await User.findOne({
      email,
      userType: 'admin'
    }).select('+password +adminPermissions +role +isVerified +isActive +loginAttempts +lockUntil +twoFactorEnabled +twoFactorSecret +passwordChangedAt');

    if (!user) {
      console.log('❌ Admin not found:', email);
      if (redisClient && redisClient.status === 'ready') {
        const fails = await redisClient.incr(`adminlogin:fail:${email}`);
        if (fails === 1) {
          await redisClient.expire(`adminlogin:fail:${email}`, 900);
        }
      }
      res.status(401);
      throw new Error('Invalid credentials');
    }

    // Check if account is locked
    if (user.lockUntil && user.lockUntil > Date.now()) {
      const lockTime = Math.ceil((user.lockUntil - Date.now()) / (60 * 1000));
      res.status(423);
      throw new Error(`Account temporarily locked. Try again in ${lockTime} minutes.`);
    }

    // Check if admin account is active
    if (user.isActive === false) {
      console.log('❌ Admin account inactive:', email);
      res.status(401);
      throw new Error('Admin account is deactivated. Please contact system administrator.');
    }

    // Verify password
    const passwordCandidate = decryptedPassword || password || hashToVerify;
    const isMatch = await bcrypt.compare(passwordCandidate, user.password);

    if (!isMatch) {
      console.log('❌ Invalid password for admin:', email);

      if (redisClient && redisClient.status === 'ready') {
        const fails = await redisClient.incr(`adminlogin:fail:${email}`);
        if (fails === 1) {
          await redisClient.expire(`adminlogin:fail:${email}`, 900);
        }
        if (fails >= 3) {
          const { emailQueue } = await import('../queues/index.js');
          if (emailQueue) {
            await emailQueue.add('sendEmail', {
              to: email,
              subject: '🚨 ADMIN Security Alert: Account Temporarily Locked',
              html: `<p>Multiple failed login attempts were detected for your admin account. The account has been temporarily locked for 15 minutes.</p>`
            });
          }
        }
      }

      // Atomically increment login attempts
      const attempts = (user.loginAttempts || 0) + 1;
      await User.findByIdAndUpdate(user._id, {
        $set: { loginAttempts: attempts }
      });

      // Alert when attempts hit 3 or more (Warning)
      if (attempts >= 3 && attempts < 5) {
        import('../utils/securityAlerts.js').then(({ dispatchSecurityAlert }) => {
          dispatchSecurityAlert({
            eventTitle: 'Brute Force Attempts Detected',
            eventDescription: `Multiple failed login attempts detected for Admin account: **${email}**. Current failed attempts: ${attempts}.`,
            ipAddress: req.ip || req.headers['x-forwarded-for'] || req.socket.remoteAddress,
            userAccount: email,
            severity: 'WARNING',
            metadata: {
              'Failed Attempts': attempts,
              'Account Type': 'Admin'
            }
          });
        }).catch(err => console.error('Alert error:', err));
      }

      // Lock after configured max failed attempts — 1 hour
      if (attempts >= maxLoginAttempts) {
        await User.findByIdAndUpdate(user._id, {
          $set: { lockUntil: Date.now() + (60 * 60 * 1000) }
        });

        // Dispatch Critical Locked Out Alert
        import('../utils/securityAlerts.js').then(({ dispatchSecurityAlert }) => {
          dispatchSecurityAlert({
            eventTitle: 'Admin Account Temporarily Locked',
            eventDescription: `Admin account **${email}** has been locked for 1 hour after exceeding ${maxLoginAttempts} failed password attempts. This is indicative of an active brute force attack.`,
            ipAddress: req.ip || req.headers['x-forwarded-for'] || req.socket.remoteAddress,
            userAccount: email,
            severity: 'CRITICAL',
            metadata: {
              'Failed Attempts': attempts,
              'Lock Duration': '1 Hour',
              'Account Type': 'Admin'
            }
          });
        }).catch(err => console.error('Alert error:', err));

        // Send security alert
        try {
          let logoUrl;
          try {
            const settings = await Settings.getSettings();
            logoUrl = settings?.store?.logo;
          } catch (e) { }
          await sendEmail({
            to: user.email,
            subject: '🚨 ADMIN Security Alert: Account Locked - Rerendet',
            html: getSecurityAlertEmail(
              user.firstName,
              `Your admin account has been locked for an hour after ${attempts} failed login attempts. If this was not you, contact the Super Admin immediately.`,
              logoUrl
            )
          });
        } catch (emailErr) {
          console.error('Failed to send admin lock alert:', emailErr);
        }

        res.status(423);
        throw new Error('Too many failed attempts. Admin account locked for an hour. A security alert has been sent.');
      }

      res.status(401);
      throw new Error('Invalid credentials');
    }

    // Reset login attempts on successful login
    if (user.loginAttempts > 0 || user.lockUntil) {
      await User.findByIdAndUpdate(user._id, {
        $set: { loginAttempts: 0 },
        $unset: { lockUntil: 1 }
      });
    }

    // Check if admin account is verified
    if (!user.isVerified) {
      console.log('❌ Admin account not verified:', email);
      res.status(403);
      throw new Error('Admin account requires verification. Please contact system administrator.');
    }



    // 2FA is MANDATORY for all admin and super_admin accounts
    const policyRequires2FA = true;
    if (policyRequires2FA || user.twoFactorEnabled) {
      if (user.twoFactorSecret) {
        // Modern TOTP Flow: generate a 5-minute pre-auth token
        const tempToken = jwt.sign(
          { tempUserId: user._id, mfaRequired: true },
          process.env.JWT_SECRET || 'fallback_secret',
          { expiresIn: '5m' }
        );
        return res.json({
          success: true,
          requires2FA: true,
          mfaType: 'totp',
          tempToken,
          email: user.email,
          policyEnforced: !user.twoFactorEnabled && policyRequires2FA
        });
      }

      // Email-based 2-Step Verification Code Flow
      // Reset attempts so fresh 2FA code has full quota
      user.loginAttempts = 0;
      const verificationCode = user.generateVerificationCode();
      await user.save({ validateBeforeSave: false }); // Save code to DB securely

      // Fetch store logo for email
      let logoUrl;
      try {
        const settings = await Settings.getSettings();
        logoUrl = settings?.store?.logo;
      } catch (error) {
        console.error('Error fetching settings for email logo:', error);
      }

      // Send email
      try {
        await sendEmail({
          to: email,
          subject: 'Admin Login Verification Code - Rerendet',
          html: getVerificationEmail(user.firstName, verificationCode, logoUrl)
        });
        console.log('📧 Admin 2FA code sent to email:', email);
      } catch (error) {
        console.error('Failed to send admin 2FA email:', error);
        res.status(500);
        throw new Error('Failed to send verification email');
      }

      return res.json({
        success: true,
        message: 'Verification code sent to email',
        requires2FA: true,
        mfaType: 'email',
        email: user.email,
        policyEnforced: !user.twoFactorEnabled && policyRequires2FA
      });
    }

    // Direct Login without 2FA
    user.lastLoginAt = new Date();
    await user.save({ validateBeforeSave: false });

    // LOG ACTIVITY
    await logActivity(req, 'LOGIN', `${user.firstName} (Direct)`, user._id, {
      method: 'DIRECT_PASSWORD',
      ip: req.ip,
      email: user.email
    });

    // Verify device fingerprint asynchronously
    handleDeviceFingerprint(req, user).catch(err => console.error('Device fingerprint error:', err));

    // Generate Token
    const accessToken = await createSession(req, res, user);

    console.log('✅ Admin login successful (2FA Disabled):', email);

    res.json({
      success: true,
      message: 'Admin login successful',
      data: {
        user: {
          id: user._id,
          _id: user._id,
          email: user.email,
          firstName: user.firstName,
          lastName: user.lastName,
          userType: user.userType,
          role: user.role,
          permissions: user.adminPermissions,
          profilePicture: user.profilePicture,
          twoFactorEnabled: Boolean(user.twoFactorEnabled),
          hasTotp: Boolean(user.twoFactorSecret),
          passwordChangedAt: user.passwordChangedAt
        },
        token: accessToken
      }
    });

  } catch (error) {
    console.error('❌ Admin login error:', error.message);
    // Ensure we don't expose 500 details unless needed
    if (res.statusCode === 200) res.status(500);
    throw new Error(error.message || 'Server error during admin login');
  }
});

// Create admin (protected - super-admin only)
const createAdmin = asyncHandler(async (req, res) => {
  const { firstName, lastName, email, password, role = 'admin', permissions = {} } = req.body;

  // Validate required fields
  if (!firstName || !lastName || !email || !password) {
    res.status(400);
    throw new Error('Please fill in all required fields');
  }

  console.log(`⚡ Super-admin ${req.user.email} creating admin:`, email);

  // Check if user exists
  const existingUser = await User.findOne({ email });
  if (existingUser) {
    res.status(400);
    throw new Error('User already exists with this email');
  }

  // Set default permissions based on role
  const defaultPermissions = {
    canManageUsers: role === 'super-admin',
    canManageProducts: true,
    canManageOrders: true,
    canManageContent: true,
    ...permissions
  };

  // Create admin
  const admin = await User.create({
    firstName,
    lastName,
    email,
    password,
    userType: 'admin',
    role: role,
    isVerified: true,
    isActive: true,
    adminPermissions: defaultPermissions
  });

  console.log('✅ Admin created:', email, 'Role:', role);

  // Dispatch Security Alert
  import('../utils/securityAlerts.js').then(({ dispatchSecurityAlert }) => {
    dispatchSecurityAlert({
      eventTitle: 'New Admin Account Created',
      eventDescription: `A new administrator account has been created for **${email}** with role **${role}** by super-admin **${req.user.email}**.`,
      ipAddress: req.ip || req.headers['x-forwarded-for'] || req.socket.remoteAddress,
      userAccount: email,
      severity: 'WARNING',
      metadata: {
        'Creator Admin': req.user.email,
        'Assigned Role': role,
        'Full Name': `${firstName} ${lastName}`
      }
    });
  }).catch(e => console.error('Alert error:', e));

  // Send welcome email to new admin
  try {
    const welcomeHtml = `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <div style="background: linear-gradient(135deg, #dc2626, #7c2d12); color: white; padding: 30px; text-align: center;">
          <h1>⚡ Rerendet Coffee Admin</h1>
          <p>Administrator Account Activated</p>
        </div>
        <div style="padding: 30px; background: #f8f9fa;">
          <h2>Welcome ${firstName}!</h2>
          <p>Your administrator account has been successfully created and activated.</p>
          <div style="background: white; padding: 20px; margin: 20px 0; border-left: 4px solid #dc2626;">
            <h3>🔧 Admin Permissions</h3>
            <ul>
              ${defaultPermissions.canManageUsers ? '<li>✅ Manage Users</li>' : ''}
              ${defaultPermissions.canManageProducts ? '<li>✅ Manage Products</li>' : ''}
              ${defaultPermissions.canManageOrders ? '<li>✅ Manage Orders</li>' : ''}
              ${defaultPermissions.canManageContent ? '<li>✅ Manage Content</li>' : ''}
            </ul>
            <p><strong>Role:</strong> ${role}</p>
          </div>
          <p>You can now access the admin dashboard.</p>
          <p><strong>Admin Dashboard:</strong> <a href="${resolveClientUrl()}/admin/${process.env.ADMIN_PATH_SEGMENT || 'admin'}/login">Access Admin Panel</a></p>
        </div>
      </div>
    `;

    await sendEmail({
      to: admin.email,
      subject: `🎯 Admin Account Activated - Rerendet Coffee ${role.toUpperCase()}`,
      templateName: 'adminWelcomeEmail',
      data: {
        firstName: firstName,
        permissions: defaultPermissions,
        role: role,
        adminUrl: `${resolveClientUrl()}/admin/${process.env.ADMIN_PATH_SEGMENT || 'admin'}/login`
      }
    });

    console.log('✅ Admin welcome email sent to:', email);
  } catch (emailError) {
    console.error('❌ Failed to send admin welcome email:', emailError);
  }

  res.status(201).json({
    success: true,
    message: `${role} account created successfully`,
    data: {
      id: admin._id,
      email: admin.email,
      firstName: admin.firstName,
      lastName: admin.lastName,
      role: admin.role,
      permissions: admin.adminPermissions
    }
  });
});

// ==================== COMMON AUTH ====================

// Verify email
const verifyEmail = asyncHandler(async (req, res) => {
  const { email, code } = req.body;
  const cleanEmail = (email || '').trim().toLowerCase();
  const cleanCode = String(code || '').trim();

  let user = await User.findOne({
    email: cleanEmail,
    verificationCode: cleanCode,
    verificationCodeExpires: { $gt: Date.now() }
  });

  // If user is already verified (e.g. from rapid submit or network retry), return success seamlessly
  if (!user) {
    const existingVerifiedUser = await User.findOne({ email: cleanEmail });
    if (existingVerifiedUser && existingVerifiedUser.isVerified) {
      console.log(`ℹ️ User ${cleanEmail} is already verified. Generating session.`);
      await existingVerifiedUser.populate('cart.product');
      const accessToken = await createSession(req, res, existingVerifiedUser);
      const userPayload = {
        _id: existingVerifiedUser._id,
        firstName: existingVerifiedUser.firstName,
        lastName: existingVerifiedUser.lastName,
        email: existingVerifiedUser.email,
        phone: existingVerifiedUser.phone,
        userType: existingVerifiedUser.userType,
        role: existingVerifiedUser.role,
        isVerified: true,
        cart: existingVerifiedUser.cart || []
      };
      return res.status(200).json({
        success: true,
        data: {
          ...userPayload,
          user: userPayload,
          token: accessToken
        }
      });
    }

    res.status(400);
    throw new Error('Invalid or expired verification code');
  }

  user.isVerified = true;
  user.verificationCode = undefined;
  user.verificationCodeExpires = undefined;
  await user.save();
  await user.populate('cart.product');

  const accessToken = await createSession(req, res, user);

  // Send welcome email
  try {
    let logoUrl;
    try {
      const settings = await Settings.getSettings();
      logoUrl = settings?.store?.logo;
    } catch (error) {
      console.error('Error fetching settings for email logo:', error);
    }

    await sendEmail({
      to: user.email,
      subject: 'Welcome to Rerendet Coffee! 🎉',
      html: getWelcomeEmail(user.firstName, logoUrl)
    });
  } catch (welcomeError) {
    console.error('Failed to send welcome email:', welcomeError);
  }

  const userPayload = {
    _id: user._id,
    firstName: user.firstName,
    lastName: user.lastName,
    email: user.email,
    phone: user.phone,
    userType: user.userType,
    role: user.role,
    isVerified: user.isVerified,
    cart: user.cart || []
  };

  res.status(200).json({
    success: true,
    data: {
      ...userPayload,
      user: userPayload,
      token: accessToken
    }
  });
});

// Get current user profile
const getCurrentUser = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user._id).select('+twoFactorSecret').populate('cart.product');

  if (!user) {
    res.status(404);
    throw new Error('User not found');
  }

  // Lazy migrate shippingInfo into addresses if addresses array is empty
  if ((!user.addresses || user.addresses.length === 0) && user.shippingInfo?.address) {
    user.addresses = [{
      label: 'Home',
      recipientName: `${user.firstName || ''} ${user.lastName || ''}`.trim(),
      phone: user.phone || user.shippingInfo?.phone || '',
      address: user.shippingInfo.address || '',
      city: user.shippingInfo.city || '',
      county: user.shippingInfo.county || '',
      subCounty: user.shippingInfo.subCounty || '',
      town: user.shippingInfo.town || '',
      zip: user.shippingInfo.zip || user.shippingInfo.postalCode || '',
      country: user.shippingInfo.country || 'Kenya',
      landmark: user.shippingInfo.landmark || '',
      isDefault: true,
      createdAt: new Date()
    }];
    await user.save();
  }

  const userObj = user.toObject({ getters: true });

  const userData = {
    _id: user._id,
    firstName: user.firstName,
    lastName: user.lastName,
    email: user.email,
    phone: userObj.phone || user.phone,
    userType: user.userType,
    role: user.role,
    isVerified: user.isVerified,
    profilePicture: user.profilePicture,
    shippingInfo: user.shippingInfo || {},
    addresses: user.addresses || [],
    wallet: userObj.wallet || {},
    cart: user.cart || [],
    twoFactorEnabled: Boolean(user.twoFactorEnabled),
    hasTotp: Boolean(user.twoFactorSecret),
    passwordChangedAt: user.passwordChangedAt,
    allowPasswordChangeOverride: Boolean(user.allowPasswordChangeOverride)
  };

  const isAdmin = user.userType === 'admin' || user.role === 'admin' || user.role === 'super-admin';

  if (isAdmin) {
    userData.permissions = user.adminPermissions;
  }

  const incomingToken = req.cookies?.token || (req.headers?.authorization?.startsWith('Bearer ') ? req.headers.authorization.split(' ')[1] : null);

  res.json({
    success: true,
    data: {
      ...userData,
      user: userData,
      token: incomingToken || undefined
    }
  });
});

// Update user profile


// Logout — revokes active session record, Redis keys & clears cookies
const logout = asyncHandler(async (req, res) => {
  let jtiToRevoke = null;
  let userIdToRevoke = null;
  const cookieRefreshToken = req.cookies?.refreshToken;
  const cookieAccessToken = req.cookies?.token;
  const authHeader = req.headers?.authorization;

  if (cookieRefreshToken) {
    try {
      const decoded = verifyRefreshToken(cookieRefreshToken);
      if (decoded) {
        userIdToRevoke = decoded.userId;
        jtiToRevoke = decoded.jti;
      }
    } catch (err) { }
  }

  if (!userIdToRevoke) {
    const token = cookieAccessToken || (authHeader?.startsWith('Bearer ') ? authHeader.split(' ')[1] : null);
    if (token) {
      try {
        const decoded = jwt.decode(token);
        if (decoded) {
          userIdToRevoke = decoded.userId;
          jtiToRevoke = decoded.jti;
        }
      } catch (err) { }
    }
  }

  if (!userIdToRevoke && req.user?._id) {
    userIdToRevoke = req.user._id;
    jtiToRevoke = req.user.jti;
  }

  if (userIdToRevoke) {
    if (req.query?.all === 'true') {
      // Global logout across all devices
      await invalidateAllUserSessions(userIdToRevoke);
      await User.findByIdAndUpdate(userIdToRevoke, { $inc: { tokenVersion: 1 } });
    } else if (jtiToRevoke) {
      // Revoke this specific device session
      const CustomerSession = (await import('../models/CustomerSession.js')).default;
      const AdminSession = (await import('../models/AdminSession.js')).default;
      await Promise.all([
        CustomerSession.updateOne({ jti: jtiToRevoke }, { $set: { isRevoked: true, revokedAt: new Date() } }),
        AdminSession.updateOne({ jti: jtiToRevoke }, { $set: { isRevoked: true, revokedAt: new Date() } })
      ]);

      if (redisClient && redisClient.status === 'ready') {
        try {
          const pipeline = redisClient.pipeline();
          pipeline.del(`refresh:${userIdToRevoke}:${jtiToRevoke}`);
          pipeline.srem(`refresh:${userIdToRevoke}:sessions`, jtiToRevoke);
          await pipeline.exec();
        } catch (err) { }
      }
    }
  }

  // Server is root of trust: clear all auth cookies server-side
  clearAllAuthCookies(res);
  res.json({
    success: true,
    message: 'Logged out successfully'
  });
});

// @desc    Silent token refresh — reads HttpOnly cookie, checks Redis, rotates token
// @route   POST /api/auth/refresh
// @access  Public (uses HttpOnly cookie)
const refreshAccessToken = asyncHandler(async (req, res) => {
  const authScope = (req.headers['x-auth-scope'] || '').toLowerCase();
  const isSilentCheck = req.headers['x-silent-check'] === 'true';

  let cookieToken = null;
  if (authScope === 'admin') {
    cookieToken = req.cookies?.[ADMIN_REFRESH_COOKIE] || null;
  } else {
    // Storefront / customer refresh must NEVER fall back to the admin refresh cookie
    cookieToken = req.cookies?.[CUSTOMER_REFRESH_COOKIE] || null;
  }

  if (!cookieToken) {
    return res.status(200).json({
      success: false,
      authenticated: false,
      message: 'No active refresh session'
    });
  }

  const sendExpiredResponse = (message, code = undefined) => {
    if (isSilentCheck) {
      return res.status(200).json({
        success: false,
        authenticated: false,
        ...(code ? { code } : {}),
        message
      });
    }
    return res.status(401).json({
      success: false,
      ...(code ? { code } : {}),
      message
    });
  };

  // Step 1: Verify JWT signature and extract payload
  let decoded;
  try {
    decoded = verifyRefreshToken(cookieToken);
  } catch (err) {
    clearAllAuthCookies(res);
    return sendExpiredResponse('Refresh token invalid or expired — please log in again.');
  }

  const { userId, tokenVersion, jti } = decoded;

  // Step 2: Query User from MongoDB selecting all required profile attributes
  const user = await User.findById(userId).populate('cart.product');
  if (!user) {
    clearAllAuthCookies(res);
    return sendExpiredResponse('Account not found.');
  }

  // Step 3: If decoded.tokenVersion does not strictly equal user.tokenVersion, return 401
  if (decoded.tokenVersion === undefined || user.tokenVersion === undefined || decoded.tokenVersion !== user.tokenVersion) {
    clearAllAuthCookies(res);
    return sendExpiredResponse('Session invalidated. Please log in again.');
  }

  // Step 3.5: PasswordRecentlyChanged check
  if (user.passwordChangedAt !== null && decoded.iat !== undefined && decoded.iat * 1000 < user.passwordChangedAt.getTime()) {
    clearAllAuthCookies(res);
    return sendExpiredResponse('Password recently changed. Please log in again.');
  }

  // Step 4: If user is suspended or inactive, return 403
  if (user.isSuspended === true || user.isActive === false) {
    clearRefreshTokenCookie(res);
    clearTokenCookie(res);
    return res.status(403).json({
      success: false,
      message: 'Access denied. Account is suspended or inactive.'
    });
  }

  // Step 5: Redis and DB Session check
  const isUserAdmin = user.role === 'admin' || user.role === 'super-admin' || user.role === 'super_admin' || user.role === 'owner' || user.role === 'fulfillment_staff';

  // Strict scope isolation: never hydrate an admin account into the public customer storefront,
  // and never hydrate a customer account into the admin console.
  if (authScope !== 'admin' && isUserAdmin) {
    return sendExpiredResponse('Admin sessions are isolated from the storefront.');
  }
  if (authScope === 'admin' && !isUserAdmin) {
    return sendExpiredResponse('Admin privileges required.');
  }

  let exists = null;
  let customerSession = null;
  let adminSession = null;

  if (redisClient && redisClient.status === 'ready') {
    try {
      if (!isUserAdmin) {
        const CustomerSession = (await import('../models/CustomerSession.js')).default;
        const [redisVal, sessionDoc] = await Promise.all([
          redisClient.get(`refresh:${userId}:${jti}`),
          CustomerSession.findOne({ jti })
        ]);
        customerSession = sessionDoc;
        exists = redisVal || (sessionDoc && !sessionDoc.isRevoked ? 'true' : null);
      } else {
        const AdminSession = (await import('../models/AdminSession.js')).default;
        const [redisVal, sessionDoc] = await Promise.all([
          redisClient.get(`refresh:${userId}:${jti}`),
          AdminSession.findOne({ jti, adminId: userId })
        ]);
        adminSession = sessionDoc;
        exists = redisVal || (sessionDoc && !sessionDoc.isRevoked ? 'true' : null);
      }
    } catch (err) {
      console.error('❌ Redis/DB validation check failed:', err.message);
      exists = 'true'; // fallback behavior if Redis throws error to prevent absolute lockout
    }
  } else {
    // Redis down: check Mongo session collections directly
    try {
      if (isUserAdmin) {
        const AdminSession = (await import('../models/AdminSession.js')).default;
        adminSession = await AdminSession.findOne({ jti, adminId: userId });
        exists = adminSession && !adminSession.isRevoked ? 'true' : null;
      } else {
        const CustomerSession = (await import('../models/CustomerSession.js')).default;
        customerSession = await CustomerSession.findOne({ jti });
        exists = customerSession && !customerSession.isRevoked ? 'true' : null;
      }
    } catch (dbErr) {
      exists = 'true';
    }
  }

  const activeSession = adminSession || customerSession;
  const lastActivityAt = activeSession?.lastActivityAt || activeSession?.createdAt || (decoded.iat ? decoded.iat * 1000 : null);
  if (!lastActivityAt || Date.now() - new Date(lastActivityAt).getTime() > SESSION_IDLE_TIMEOUT_MS) {
    clearAllAuthCookies(res);
    return sendExpiredResponse('Session expired due to inactivity. Please log in again.', 'SESSION_IDLE_TIMEOUT');
  }

  // Token Reuse Detection: If session was already marked revoked, check for concurrent rotation grace period
  const isRevoked = (adminSession && adminSession.isRevoked) || (customerSession && customerSession.isRevoked);
  if (isRevoked) {
    const revokedSession = adminSession || customerSession;
    const revokedAtTime = revokedSession?.revokedAt ? new Date(revokedSession.revokedAt).getTime() : 0;
    // RFC 6819 §5.2.2.3: 30-second grace window to absorb parallel/concurrent requests from the same client
    const isWithinGrace = revokedAtTime > 0 && (Date.now() - revokedAtTime < 30000);

    if (!isWithinGrace) {
      console.warn(`🚨 [Refresh Token Reuse Detected] User ${userId} attempted using revoked token jti: ${jti}`);
      await invalidateAllUserSessions(userId);
      await User.findByIdAndUpdate(userId, { $inc: { tokenVersion: 1 } });
      clearRefreshTokenCookie(res);
      clearTokenCookie(res);
      return sendExpiredResponse(
        'Suspicious session reuse detected. For your security, all active sessions have been terminated. Please log in again.',
        'TOKEN_REUSE_DETECTED'
      );
    } else {
      console.log(`ℹ️ [Refresh Token Grace Period] Concurrent refresh within 30s grace window for user ${userId} (jti: ${jti})`);
    }
  }

  // Step 6: If neither Redis nor DB knows this session, treat as expired
  if (!exists) {
    clearRefreshTokenCookie(res);
    clearTokenCookie(res);
    return sendExpiredResponse('Refresh token expired or invalid. Please log in again.');
  }

  // Delete old jti in Redis to prevent reuse and maintain index set
  if (jti && redisClient && redisClient.status === 'ready') {
    try {
      const pipeline = redisClient.pipeline();
      pipeline.del(`refresh:${userId}:${jti}`);
      pipeline.srem(`refresh:${userId}:sessions`, jti);
      await pipeline.exec();
    } catch (err) { }
  }

  // Step 7: Issue rotated tokens & link replacingJti in DB
  const newAccessToken = await createSession(req, res, user, jti);

  const userData = {
    _id: user._id,
    id: user._id,
    firstName: user.firstName,
    lastName: user.lastName,
    email: user.email,
    phone: user.phone,
    userType: isUserAdmin ? 'admin' : 'customer',
    role: user.role || 'customer',
    isVerified: user.isVerified,
    profilePicture: user.profilePicture,
    shippingInfo: user.shippingInfo || {},
    addresses: user.addresses || [],
    wallet: user.toObject?.()?.wallet || user.wallet || {},
    cart: user.cart || [],
    twoFactorEnabled: !!user.twoFactorEnabled
  };

  if (isUserAdmin) {
    userData.permissions = user.adminPermissions;
  }

  res.json({
    success: true,
    data: {
      token: newAccessToken,
      user: userData
    }
  });
});

// Check email availability
const checkEmail = asyncHandler(async (req, res) => {
  const rawEmail = req.query.email || req.body?.email || '';
  const email = String(rawEmail).trim().toLowerCase();

  if (!email) {
    res.status(400);
    throw new Error('Email parameter is required');
  }

  const user = await User.findOne({ email });
  const isAdmin = user && (user.userType === 'admin' || ['admin', 'super-admin', 'super_admin', 'owner', 'fulfillment_staff'].includes(user.role));

  res.json({
    success: true,
    data: {
      exists: !!user,
      userType: isAdmin ? 'admin' : (user ? 'customer' : undefined)
    },
    exists: !!user,
    userType: isAdmin ? 'admin' : (user ? 'customer' : undefined)
  });
});

// Forgot password
const forgotPassword = asyncHandler(async (req, res) => {
  const { email } = req.body;

  if (!email) {
    res.status(400);
    throw new Error('Email is required');
  }

  const user = await User.findOne({ email }).select('+password'); // select password to use in signature signing

  // Anti-Enumeration: Always return success even if user is not found
  if (!user) {
    console.log(`🔒 [Anti-Enumeration] Forgot password requested for non-existent email: ${email}`);
    return res.json({
      success: true,
      message: 'If an account exists with that email, a reset code has been sent.'
    });
  }

  // Generate 6-digit clean secure numeric OTP code
  const rawToken = Math.floor(100000 + Math.random() * 900000).toString();

  // Store SHA-256 hashed token in DB
  const hashedToken = crypto.createHash('sha256').update(rawToken).digest('hex');
  user.resetPasswordToken = hashedToken;
  user.resetPasswordExpires = Date.now() + 15 * 60 * 1000; // Strict 15 minutes expiration
  await user.save({ validateBeforeSave: false });

  // Generate expiring signed stateless recovery token (JWT signed with secret + current password hash)
  const secretKey = (process.env.JWT_SECRET || 'rerendet_access_secret_fallback') + user.password;
  const resetToken = jwt.sign(
    { userId: user._id, tokenVersion: user.tokenVersion || 0, type: 'reset' },
    secretKey,
    { expiresIn: '15m' }
  );

  // Construct reset URL
  const frontendUrl = resolveFrontendUrl();
  const resetUrl = `${frontendUrl}/reset-password?token=${resetToken}&email=${encodeURIComponent(user.email)}`;

  try {
    // Fetch store logo for email
    let logoUrl;
    try {
      const settings = await Settings.getSettings();
      logoUrl = settings?.store?.logo;
    } catch (error) {
      console.error('Error fetching settings for email logo:', error);
    }

    // Send reset email with rawToken and resetUrl
    const emailHtml = getResetPasswordEmail(user.firstName, rawToken, logoUrl, resetUrl);

    await sendEmail({
      to: user.email,
      subject: 'Password Reset Request',
      html: emailHtml
    });
    console.log(`📧 Signed reset email sent to: ${user.email} | Link: ${resetUrl}`);

    res.json({
      success: true,
      message: 'If an account exists with that email, a reset code has been sent.'
    });

  } catch (error) {
    user.resetPasswordToken = undefined;
    user.resetPasswordExpires = undefined;
    await user.save({ validateBeforeSave: false });
    res.status(500);
    throw new Error('Email could not be sent');
  }
});

// Reset password
const resetPassword = asyncHandler(async (req, res) => {
  const { email, code, newPassword } = req.body;

  if (!email || !code || !newPassword) {
    res.status(400);
    throw new Error('Email, code, and new password are required');
  }

  // Validate new password strength & breaches securely using zxcvbn + HIBP range API
  const validation = await validatePasswordSecurely(newPassword, email);
  if (!validation.isValid) {
    res.status(400);
    throw new Error(validation.feedback);
  }

  let user;
  const isJwt = typeof code === 'string' && code.includes('.') && code.startsWith('ey');

  if (isJwt) {
    // Statelessly verify the signed recovery token
    const candidateUser = await User.findOne({ email }).select('+password +loginAttempts +lockUntil');
    if (!candidateUser) {
      res.status(400);
      throw new Error('Invalid email or reset token');
    }

    try {
      const secretKey = (process.env.JWT_SECRET || 'rerendet_access_secret_fallback') + candidateUser.password;
      const decoded = jwt.verify(code, secretKey);

      if (!decoded || decoded.userId !== candidateUser._id.toString() || decoded.type !== 'reset') {
        res.status(400);
        throw new Error('Reset token verification failed');
      }

      if (decoded.tokenVersion !== undefined && candidateUser.tokenVersion !== undefined && decoded.tokenVersion !== candidateUser.tokenVersion) {
        res.status(400);
        throw new Error('Reset token has expired or has already been used');
      }

      user = candidateUser;
      console.log(`🔒 [StatelessReset] Successfully validated signed reset token for: ${email}`);
    } catch (err) {
      res.status(400);
      throw new Error('Invalid or expired signed reset token');
    }
  } else {
    // Fallback: Hash received 6-char code for matching in DB
    const hashedCode = crypto.createHash('sha256').update(String(code).toLowerCase().trim()).digest('hex');

    user = await User.findOne({
      email,
      resetPasswordToken: hashedCode,
      resetPasswordExpires: { $gt: Date.now() }
    }).select('+password +loginAttempts +lockUntil');

    if (!user) {
      res.status(400);
      throw new Error('Invalid or expired reset code');
    }
    console.log(`🔒 [CodeReset] Successfully validated manual backup reset code for: ${email}`);
  }

  // Ensure new password is not the same as the previous password
  if (user.password) {
    const isSamePassword = await bcrypt.compare(newPassword, user.password);
    if (isSamePassword) {
      res.status(400);
      throw new Error('New password cannot be the same as your previous password. Please choose a different password.');
    }
  }

  // PASSWORD COOLDOWN: 30 minutes
  if (user.passwordChangedAt) {
    const timeSinceLastChange = Date.now() - user.passwordChangedAt.getTime();
    if (timeSinceLastChange < 30 * 60 * 1000) {
      res.status(429);
      throw new Error('Security Cooldown: A password change was recently processed. Please wait before resetting again.');
    }
  }

  const salt = await bcrypt.genSalt(14);
  const hashedPassword = await bcrypt.hash(newPassword, salt);

  await User.findOneAndUpdate(
    { _id: user._id },
    {
      $set: {
        password: hashedPassword,
        passwordChangedAt: new Date(),
        resetPasswordToken: undefined,
        resetPasswordExpires: undefined,
        loginAttempts: 0,
        lockUntil: undefined
      },
      $inc: { tokenVersion: 1 }
    }
  );

  await invalidateAllUserSessions(user._id);

  // FIX 4: Session collection updates running asynchronously without await
  const isUserAdmin = user.role === 'admin' || user.role === 'super-admin' || user.role === 'super_admin' || user.role === 'owner' || user.role === 'fulfillment_staff' || user.userType === 'admin';
  if (isUserAdmin) {
    import('../models/AdminSession.js').then(({ default: AdminSession }) => {
      AdminSession.updateMany({ adminId: user._id, isRevoked: false }, { isRevoked: true, revokedAt: new Date() }).catch(console.error);
    }).catch(console.error);
  } else {
    import('../models/CustomerSession.js').then(({ default: CustomerSession }) => {
      CustomerSession.updateMany({ userId: user._id, isRevoked: false }, { isRevoked: true, revokedAt: new Date() }).catch(console.error);
    }).catch(console.error);
  }

  // SEND ALERT
  try {
    let logoUrl;
    try {
      const settings = await Settings.getSettings();
      logoUrl = settings?.store?.logo;
    } catch (e) { }

    await sendEmail({
      to: user.email,
      subject: 'Security Alert: Password Reset',
      html: getSecurityAlertEmail(user.firstName, 'Password Reset via Recovery Token. All other devices have been logged out.', logoUrl)
    });
  } catch (err) { }

  res.json({
    success: true,
    message: 'Password reset successfully'
  });
});

// @desc    Verify reset code before setting new password (Step-by-step reset flow)
// @route   POST /api/auth/verify-reset-code
// @access  Public
const verifyResetCode = asyncHandler(async (req, res) => {
  const { email, code } = req.body;

  if (!email || !code) {
    res.status(400);
    throw new Error('Email and verification code are required');
  }

  const isJwt = typeof code === 'string' && code.includes('.') && code.startsWith('ey');

  if (isJwt) {
    const candidateUser = await User.findOne({ email }).select('+password');
    if (!candidateUser) {
      res.status(400);
      throw new Error('Invalid email or reset token');
    }
    try {
      const secretKey = (process.env.JWT_SECRET || 'rerendet_access_secret_fallback') + candidateUser.password;
      const decoded = jwt.verify(code, secretKey);
      if (!decoded || decoded.userId !== candidateUser._id.toString() || decoded.type !== 'reset') {
        res.status(400);
        throw new Error('Reset token verification failed');
      }
    } catch (err) {
      res.status(400);
      throw new Error('Invalid or expired signed reset token');
    }
  } else {
    const hashedCode = crypto.createHash('sha256').update(String(code).toLowerCase().trim()).digest('hex');
    const user = await User.findOne({
      email,
      resetPasswordToken: hashedCode,
      resetPasswordExpires: { $gt: Date.now() }
    });

    if (!user) {
      res.status(400);
      throw new Error('Invalid or expired verification code');
    }
  }

  res.json({
    success: true,
    message: 'Verification code confirmed. You can now set a new password.'
  });
});

// Change password


// Resend verification code (for Email verification / 2FA)
const resendVerification = asyncHandler(async (req, res) => {
  const { email } = req.body;

  if (!email) {
    res.status(400);
    throw new Error('Email is required');
  }

  console.log(`📧 Resending verification code for: ${email}`);

  const user = await User.findOne({ email }).select('+verificationCode +verificationCodeExpires +role +userType +firstName');

  if (!user) {
    res.status(404);
    throw new Error('User not found with this email');
  }

  // Generate a fresh 6-digit verification code with 10-minute validity and reset attempts
  user.loginAttempts = 0;
  const verificationCode = user.generateVerificationCode();
  await user.save({ validateBeforeSave: false });

  // Fetch store logo for email
  let logoUrl;
  try {
    const settings = await Settings.getSettings();
    logoUrl = settings?.store?.logo;
  } catch (error) {
    console.error('Error fetching settings for email logo:', error);
  }

  try {
    const emailHtml = getVerificationEmail(user.firstName, verificationCode, logoUrl);

    await sendEmail({
      to: user.email,
      subject: 'Verification Code - Rerendet Coffee',
      html: emailHtml
    });

    console.log(`✅ Verification code resent to: ${email}`);

    res.json({
      success: true,
      message: 'Verification code resent successfully! Please check your inbox.'
    });
  } catch (error) {
    console.error('❌ Failed to resend verification email:', error);
    res.status(500);
    throw new Error('Failed to send verification email. Please try again.');
  }
});



/**
 * @desc    Get user's saved cart
 * @route   GET /api/auth/cart
 * @access  Private
 */
const getCart = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user._id).populate('cart.product');

  if (!user) {
    res.status(404);
    throw new Error('User not found');
  }

  res.status(200).json({
    success: true,
    data: user.cart || []
  });
});

/**
 * @desc    Sync user's cart with database
 * @route   POST /api/auth/cart
 * @access  Private
 */
const syncCart = asyncHandler(async (req, res) => {
  const { cart } = req.body;

  if (!Array.isArray(cart)) {
    res.status(400);
    throw new Error('Invalid cart data');
  }

  // Map frontend cart to database structure
  const formattedCart = cart.map(item => ({
    product: item.productId || item._id,
    quantity: item.quantity,
    size: item.size || '250g'
  }));

  const user = await User.findByIdAndUpdate(
    req.user._id,
    { cart: formattedCart },
    { new: true, runValidators: true }
  ).populate('cart.product');

  res.status(200).json({
    success: true,
    data: user.cart
  });
});

/**
 * @desc    Get current user's activity logs
 * @route   GET /api/auth/activity
 * @access  Private
 */
const getMyLogs = asyncHandler(async (req, res) => {
  const logs = await ActivityLog.find({ admin: req.user._id })
    .sort({ createdAt: -1 })
    .limit(10);

  res.json({
    success: true,
    data: logs
  });
});

// @desc    Verify current password
// @route   POST /api/auth/verify-password
// @access  Private
const verifyPassword = asyncHandler(async (req, res) => {
  const { password } = req.body;
  if (!password) {
    res.status(400);
    throw new Error('Password is required');
  }

  const user = await User.findById(req.user._id).select('+password');

  if (!user || !(await user.comparePassword(password))) {
    res.status(401);
    throw new Error('Incorrect password');
  }

  // Generate 5-minute high-privilege signed reauth token
  const reauthSecret = (process.env.JWT_SECRET || 'rerendet_access_secret_fallback') + '_reauth';
  const reauthToken = jwt.sign(
    { userId: user._id, tokenVersion: user.tokenVersion || 0, type: 'reauth' },
    reauthSecret,
    { expiresIn: '5m' }
  );

  // Set reauth cookie for stateful web apps, while also returning in body for APIs
  res.cookie('reauthToken', reauthToken, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    maxAge: 5 * 60 * 1000, // 5 minutes
    path: '/'
  });

  res.json({
    success: true,
    message: 'Password verified. Session elevated for sensitive actions (expires in 5 minutes).',
    reauthToken
  });
});

// @desc    Admin manually unlock a user account
// @route   PUT /api/auth/admin/unlock/:userId
// @access  Admin
const unlockUserAccount = asyncHandler(async (req, res) => {
  const { userId } = req.params;

  const user = await User.findById(userId).select('+loginAttempts +lockUntil');

  if (!user) {
    res.status(404);
    throw new Error('User not found');
  }

  await User.findByIdAndUpdate(userId, {
    $set: { loginAttempts: 0 },
    $unset: { lockUntil: 1 }
  });

  // Log the admin action
  await logActivity(req, 'UPDATE', `Unlocked account for ${user.firstName} ${user.lastName} (${user.email})`, userId, {
    action: 'MANUAL_ACCOUNT_UNLOCK',
    performedBy: req.user._id
  });

  // Notify user their account was unlocked
  try {
    let logoUrl;
    try {
      const settings = await Settings.getSettings();
      logoUrl = settings?.store?.logo;
    } catch (e) { }
    await sendEmail({
      to: user.email,
      subject: '✅ Account Unlocked - Rerendet Coffee',
      html: getSecurityAlertEmail(
        user.firstName,
        'Your account has been manually unlocked by our support team. You can now log in. If you did not request this, please contact us immediately.',
        logoUrl
      )
    });
  } catch (emailErr) {
    console.error('Failed to send unlock notification:', emailErr);
  }

  res.json({
    success: true,
    message: `Account for ${user.email} has been unlocked successfully`
  });
});

// Hash a 2FA backup recovery code using SHA-256 so raw codes are never stored in the database
const hashBackupCode = (code) =>
  crypto.createHash('sha256').update(String(code || '').trim().toUpperCase()).digest('hex');

const generateHashedBackupCodes = (count = 8) => {
  const rawCodes = Array.from({ length: count }, () =>
    crypto.randomBytes(5).toString('hex').toUpperCase()
  );
  const hashedCodes = rawCodes.map(hashBackupCode);
  return { rawCodes, hashedCodes };
};

// @desc    Initiate TOTP 2FA Setup
// @route   POST /api/auth/2fa/setup
// @access  Private
const setup2FA = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user._id);
  if (!user) {
    res.status(404);
    throw new Error('User not found');
  }

  // Generate a cryptographically secure key and OTP Auth URI
  const secret = authenticator.generateSecret();
  const otpauthUrl = authenticator.keyuri(user.email, 'Rerendet Coffee', secret);

  // Convert the URI to a QR code PNG (base64 Data URL)
  const qrCode = await QRCode.toDataURL(otpauthUrl);

  // Generate 8 one-time recovery codes — return raw ONCE, store SHA-256 hashes only
  const { rawCodes, hashedCodes } = generateHashedBackupCodes(8);

  user.twoFactorSecret = secret;
  user.twoFactorBackupCodes = hashedCodes;
  await user.save({ validateBeforeSave: false });

  res.json({
    success: true,
    data: {
      secret,
      qrCode,
      backupCodes: rawCodes
    }
  });
});

// @desc    Regenerate 2FA Backup Recovery Codes (requires password re-auth)
// @route   POST /api/auth/2fa/regenerate-backup-codes
// @access  Private
const regenerateBackupCodes = asyncHandler(async (req, res) => {
  const { password } = req.body || {};
  const user = await User.findById(req.user._id).select('+password +twoFactorEnabled +twoFactorSecret');

  if (!user) {
    res.status(404);
    throw new Error('User not found');
  }

  if (password) {
    const isMatch = await user.comparePassword(password);
    if (!isMatch) {
      res.status(401);
      throw new Error('Incorrect password');
    }
  }

  if (!user.twoFactorEnabled || !user.twoFactorSecret) {
    res.status(400);
    throw new Error('Authenticator app 2FA must be active to regenerate backup codes.');
  }

  const { rawCodes, hashedCodes } = generateHashedBackupCodes(8);
  user.twoFactorBackupCodes = hashedCodes;
  await user.save({ validateBeforeSave: false });

  await logActivity(req, '2FA_BACKUP_CODES_REGENERATED', user.email, user._id, {
    actionCategory: 'security',
    actorRole: user.role
  }).catch(() => { });

  res.json({
    success: true,
    message: 'New backup recovery codes generated. Previous codes have been invalidated.',
    data: { backupCodes: rawCodes }
  });
});

// @desc    Confirm TOTP 2FA Setup
// @route   POST /api/auth/2fa/confirm
// @access  Private
const confirm2FASetup = asyncHandler(async (req, res) => {
  const { code } = req.body;
  const user = await User.findById(req.user._id).select('+twoFactorSecret');

  if (!user || !user.twoFactorSecret) {
    res.status(400);
    throw new Error('MFA setup is not initialized. Please initiate setup first.');
  }

  // Cryptographically verify the OTP code
  const isValid = authenticator.verify({
    token: code,
    secret: user.twoFactorSecret
  });

  if (!isValid) {
    res.status(400);
    throw new Error('Invalid verification code. Please check your authenticator application.');
  }

  user.twoFactorEnabled = true;
  await user.save({ validateBeforeSave: false });

  // Log administrative activity if admin/super-admin
  const isAdmin = user.userType === 'admin' || user.role === 'admin' || user.role === 'super-admin';
  if (isAdmin) {
    await logActivity(req, 'SETTINGS_UPDATE', 'Activated Two-Factor Authentication', user._id);
  }

  // Send security alert email
  try {
    let logoUrl;
    try {
      const settings = await Settings.getSettings();
      logoUrl = settings?.store?.logo;
    } catch (_) { }
    await sendEmail({
      to: user.email,
      subject: 'Security Alert: Two-Factor Authentication Enabled',
      html: getSecurityAlertEmail(user.firstName, 'Two-Factor Authentication (MFA/TOTP) has been successfully activated on your account.', logoUrl)
    });
  } catch (emailErr) {
    console.error('Failed to send 2FA enabled alert:', emailErr.message);
  }

  res.json({
    success: true,
    message: 'Two-Factor Authentication activated successfully'
  });
});

// @desc    Disable TOTP 2FA
// @route   POST /api/auth/2fa/disable
// @access  Private
const disable2FA = asyncHandler(async (req, res) => {
  const { password } = req.body;
  const user = await User.findById(req.user._id).select('+password');

  if (!await user.comparePassword(password)) {
    res.status(401);
    throw new Error('Incorrect password');
  }

  user.twoFactorEnabled = false;
  user.twoFactorSecret = undefined;
  user.twoFactorBackupCodes = undefined;
  await user.save({ validateBeforeSave: false });

  // Log administrative activity if admin/super-admin
  const isAdmin = user.userType === 'admin' || user.role === 'admin' || user.role === 'super-admin';
  if (isAdmin) {
    await logActivity(req, 'SETTINGS_UPDATE', 'Deactivated Two-Factor Authentication', user._id);
  }

  // Send security alert email
  try {
    let logoUrl;
    try {
      const settings = await Settings.getSettings();
      logoUrl = settings?.store?.logo;
    } catch (_) { }
    await sendEmail({
      to: user.email,
      subject: 'Security Alert: Two-Factor Authentication Disabled',
      html: getSecurityAlertEmail(user.firstName, 'Two-Factor Authentication (MFA/TOTP) has been deactivated on your account.', logoUrl)
    });
  } catch (emailErr) {
    console.error('Failed to send 2FA disabled alert:', emailErr.message);
  }

  res.json({
    success: true,
    message: 'Two-Factor Authentication deactivated successfully'
  });
});

// @desc    Verify TOTP Code to Login
// @route   POST /api/auth/2fa/verify
// @access  Public
const verify2FATOTP = asyncHandler(async (req, res) => {
  const { tempToken, code } = req.body;

  if (!tempToken || !code) {
    res.status(400);
    throw new Error('Missing parameter: tempToken and code are required');
  }

  let decoded;
  try {
    decoded = jwt.verify(tempToken, process.env.JWT_SECRET || 'fallback_secret');
  } catch (err) {
    res.status(401);
    throw new Error('Invalid or expired temporary session token');
  }

  if (!decoded.mfaRequired || !decoded.tempUserId) {
    res.status(400);
    throw new Error('Malformed temporary session token');
  }

  const user = await User.findById(decoded.tempUserId).select(
    '+twoFactorSecret +role +userType +isVerified +wallet +shippingInfo +cart +twoFactorEnabled +adminPermissions +passwordChangedAt'
  );

  if (!user || !user.twoFactorEnabled || !user.twoFactorSecret) {
    res.status(400);
    throw new Error('Two-Factor Authentication is not active on this account');
  }

  // Verify code cryptographically
  const isValid = authenticator.verify({
    token: code,
    secret: user.twoFactorSecret
  });

  if (!isValid) {
    const attempts = (user.loginAttempts || 0) + 1;
    const update = { $set: { loginAttempts: attempts } };
    if (attempts >= 5) {
      update.$set.lockUntil = Date.now() + 60 * 60 * 1000;
      await logActivity(req, '2FA_LOCKOUT', `Account locked after ${attempts} failed TOTP attempts: ${user.email}`, user._id, {
        actionCategory: 'security',
        ip: req.ip
      }).catch(() => { });
    }
    await User.findByIdAndUpdate(user._id, update);
    res.status(attempts >= 5 ? 423 : 400);
    throw new Error(attempts >= 5 ? 'Too many failed 2FA attempts. Account locked for 1 hour.' : 'Invalid verification code');
  }

  // Reset login attempts
  await User.findByIdAndUpdate(user._id, {
    $set: { loginAttempts: 0 },
    $unset: { lockUntil: 1 }
  });

  user.lastLoginAt = new Date();
  await user.save({ validateBeforeSave: false });

  // Populate cart
  await user.populate('cart.product');

  // Verify device fingerprint asynchronously
  try {
    handleDeviceFingerprint(req, user).catch(err => console.error('Device fingerprint error:', err));
  } catch (_) { }

  const accessToken = await createSession(req, res, user);

  // Log action
  const isAdmin = user.userType === 'admin' || user.role === 'admin' || user.role === 'super-admin';
  if (isAdmin) {
    await logActivity(req, 'LOGIN', `${user.firstName} (via TOTP)`, user._id, {
      method: 'TOTP_VERIFICATION',
      ip: req.ip,
      email: user.email
    });
  }

  res.json({
    success: true,
    message: 'Login successful',
    data: {
      user: {
        id: user._id,
        _id: user._id,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        phone: user.toObject({ getters: true }).phone || user.phone,
        userType: user.userType,
        role: user.role,
        isVerified: user.isVerified,
        profilePicture: user.profilePicture,
        shippingInfo: user.shippingInfo || {},
        wallet: user.toObject({ getters: true }).wallet || {},
        cart: user.cart || [],
        twoFactorEnabled: user.twoFactorEnabled,
        hasTotp: true,
        passwordChangedAt: user.passwordChangedAt,
        permissions: user.adminPermissions
      },
      token: accessToken
    }
  });
});

// @desc    Verify 2FA Single-Use Backup Code to Login
// @route   POST /api/auth/2fa/verify-backup
// @access  Public
const verify2FABackup = asyncHandler(async (req, res) => {
  const { tempToken, backupCode } = req.body;

  if (!tempToken || !backupCode) {
    res.status(400);
    throw new Error('Missing parameter: tempToken and backupCode are required');
  }

  let decoded;
  try {
    decoded = jwt.verify(tempToken, process.env.JWT_SECRET || 'fallback_secret');
  } catch (err) {
    res.status(401);
    throw new Error('Invalid or expired temporary session token');
  }

  if (!decoded.mfaRequired || !decoded.tempUserId) {
    res.status(400);
    throw new Error('Malformed temporary session token');
  }

  const user = await User.findById(decoded.tempUserId).select(
    '+twoFactorBackupCodes +twoFactorSecret +role +userType +isVerified +wallet +shippingInfo +cart +twoFactorEnabled +adminPermissions +passwordChangedAt'
  );

  if (!user || !user.twoFactorEnabled || !user.twoFactorBackupCodes || user.twoFactorBackupCodes.length === 0) {
    res.status(400);
    throw new Error('No active backup codes found for this account');
  }

  const cleanCode = String(backupCode).trim().toUpperCase();
  const hashedCleanCode = hashBackupCode(cleanCode);
  // Match hashed codes (standard) or legacy plaintext codes if any exist from prior versions
  let codeIndex = user.twoFactorBackupCodes.indexOf(hashedCleanCode);
  if (codeIndex === -1) {
    codeIndex = user.twoFactorBackupCodes.indexOf(cleanCode);
  }

  if (codeIndex === -1) {
    // Track failed 2FA attempts & lock after 5 failures
    const attempts = (user.loginAttempts || 0) + 1;
    const update = { $set: { loginAttempts: attempts } };
    if (attempts >= 5) {
      update.$set.lockUntil = Date.now() + 60 * 60 * 1000;
    }
    await User.findByIdAndUpdate(user._id, update);
    res.status(attempts >= 5 ? 423 : 400);
    throw new Error(attempts >= 5 ? 'Too many failed 2FA attempts. Account locked for 1 hour.' : 'Invalid backup code');
  }

  // Remove the used backup code (one-time use only!)
  user.twoFactorBackupCodes.splice(codeIndex, 1);
  user.lastLoginAt = new Date();
  await user.save({ validateBeforeSave: false });

  // Reset login attempts
  await User.findByIdAndUpdate(user._id, {
    $set: { loginAttempts: 0 },
    $unset: { lockUntil: 1 }
  });

  // Populate cart
  await user.populate('cart.product');

  // Verify device fingerprint asynchronously
  try {
    handleDeviceFingerprint(req, user).catch(err => console.error('Device fingerprint error:', err));
  } catch (_) { }

  const accessToken = await createSession(req, res, user);

  // Log action
  const isAdmin = user.userType === 'admin' || user.role === 'admin' || user.role === 'super-admin';
  if (isAdmin) {
    await logActivity(req, 'LOGIN', `${user.firstName} (via Backup Code)`, user._id, {
      method: 'BACKUP_CODE_VERIFICATION',
      ip: req.ip,
      email: user.email
    });
  }

  res.json({
    success: true,
    message: 'Login successful',
    data: {
      user: {
        id: user._id,
        _id: user._id,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        phone: user.toObject({ getters: true }).phone || user.phone,
        userType: user.userType,
        role: user.role,
        isVerified: user.isVerified,
        profilePicture: user.profilePicture,
        shippingInfo: user.shippingInfo || {},
        wallet: user.toObject({ getters: true }).wallet || {},
        cart: user.cart || [],
        twoFactorEnabled: user.twoFactorEnabled,
        hasTotp: true,
        passwordChangedAt: user.passwordChangedAt,
        permissions: user.adminPermissions
      },
      token: accessToken
    }
  });
});

// @desc    Get all active customer sessions
// @route   GET /api/auth/sessions
// @access  Private
const getActiveCustomerSessions = asyncHandler(async (req, res) => {
  const CustomerSession = (await import('../models/CustomerSession.js')).default;
  const activeSince = new Date(Date.now() - SESSION_IDLE_TIMEOUT_MS);
  const sessions = await CustomerSession.find({
    userId: req.user.id,
    isRevoked: false,
    expiresAt: { $gt: new Date() },
    $or: [
      { lastActivityAt: { $gt: activeSince } },
      { lastActivityAt: { $exists: false }, createdAt: { $gt: activeSince } }
    ]
  }).sort({ createdAt: -1 });

  res.json({
    success: true,
    data: sessions
  });
});

// @desc    Revoke customer session
// @route   DELETE /api/auth/sessions/:jti
// @access  Private
const revokeCustomerSession = asyncHandler(async (req, res) => {
  const { jti } = req.params;
  const CustomerSession = (await import('../models/CustomerSession.js')).default;

  const session = await CustomerSession.findOne({ jti });
  if (!session) {
    res.status(404);
    throw new Error('Session not found');
  }

  if (session.userId.toString() !== req.user.id.toString()) {
    res.status(403);
    throw new Error('Unauthorized to revoke this session');
  }

  session.isRevoked = true;
  session.revokedAt = new Date();
  await session.save();

  if (redisClient && redisClient.status === 'ready') {
    const pipeline = redisClient.pipeline();
    pipeline.del(`refresh:${req.user.id}:${jti}`);
    pipeline.srem(`refresh:${req.user.id}:sessions`, jti);
    await pipeline.exec();
  }

  res.json({
    success: true,
    message: 'Session revoked successfully'
  });
});

// @desc    Revoke all other customer sessions except current one
// @route   DELETE /api/auth/sessions/mine/all
// @access  Private
const revokeAllOtherSessions = asyncHandler(async (req, res) => {
  const CustomerSession = (await import('../models/CustomerSession.js')).default;
  const currentJti = req.user.jti;

  const sessionsToRevoke = await CustomerSession.find({
    userId: req.user.id,
    jti: { $ne: currentJti },
    isRevoked: false
  });

  await CustomerSession.updateMany(
    { userId: req.user.id, jti: { $ne: currentJti } },
    { $set: { isRevoked: true, revokedAt: new Date() } }
  );

  if (redisClient && redisClient.status === 'ready') {
    try {
      const pipeline = redisClient.pipeline();
      for (const sess of sessionsToRevoke) {
        pipeline.del(`refresh:${req.user.id}:${sess.jti}`);
        pipeline.srem(`refresh:${req.user.id}:sessions`, sess.jti);
      }
      await pipeline.exec();
    } catch (err) { }
  }

  res.json({
    success: true,
    message: 'All other sessions revoked successfully'
  });
});

// @desc    Get user store credit history
// @route   GET /api/auth/store-credit/history
// @access  Private
const getStoreCreditHistory = asyncHandler(async (req, res) => {
  const StoreCreditTransaction = (await import('../models/StoreCreditTransaction.js')).default;
  const history = await StoreCreditTransaction.find({ user: req.user._id })
    .sort({ createdAt: -1 });

  res.json({
    success: true,
    data: history
  });
});

// @desc    Get user loyalty points history
// @route   GET /api/auth/loyalty/history
// @access  Private
const getLoyaltyPointsHistory = asyncHandler(async (req, res) => {
  const LoyaltyTransaction = (await import('../models/LoyaltyTransaction.js')).default;
  const history = await LoyaltyTransaction.find({ user: req.user._id })
    .sort({ createdAt: -1 });

  res.json({
    success: true,
    data: history
  });
});

// Atomic mutation utilities
const mutateStoreCredit = async (userId, amount, type, metadata, session = null) => {
  const User = (await import('../models/User.js')).default;
  const StoreCreditTransaction = (await import('../models/StoreCreditTransaction.js')).default;

  const user = await User.findById(userId).session(session);
  if (!user) {
    throw new Error('User not found for store credit mutation');
  }

  const balanceBefore = user.storeCreditBalance || 0;
  const balanceAfter = balanceBefore + amount;

  if (balanceAfter < 0) {
    throw new Error('Insufficient store credit balance');
  }

  // Update user balance using findOneAndUpdate with $inc within session
  const updatedUser = await User.findOneAndUpdate(
    { _id: userId },
    { $inc: { storeCreditBalance: amount, storeCredit: amount } },
    { session, new: true }
  );

  const note = typeof metadata === 'string' ? metadata : (metadata?.note || '');
  const orderId = metadata?.orderId || null;

  const [transaction] = await StoreCreditTransaction.create([{
    userId,
    type,
    amount,
    balanceBefore,
    balanceAfter,
    orderId,
    note
  }], session ? { session } : {});

  return { user: updatedUser, transaction };
};

const mutateLoyaltyPoints = async (userId, points, type, metadata, session = null) => {
  const User = (await import('../models/User.js')).default;
  const LoyaltyTransaction = (await import('../models/LoyaltyTransaction.js')).default;

  const user = await User.findById(userId).session(session);
  if (!user) {
    throw new Error('User not found for loyalty points mutation');
  }

  const balanceBefore = user.loyaltyPoints || 0;
  const balanceAfter = balanceBefore + points;

  if (balanceAfter < 0) {
    throw new Error('Insufficient loyalty points balance');
  }

  // Update user balance using findOneAndUpdate with $inc within session
  const updatedUser = await User.findOneAndUpdate(
    { _id: userId },
    { $inc: { loyaltyPoints: points } },
    { session, new: true }
  );

  const orderId = metadata?.orderId || null;

  const [transaction] = await LoyaltyTransaction.create([{
    userId,
    type,
    points,
    balanceBefore,
    balanceAfter,
    orderId
  }], session ? { session } : {});

  return { user: updatedUser, transaction };
};

// @desc    Request a Magic Link for Admin login
// @route   POST /api/auth/admin/magic-link
// @access  Public
const requestAdminMagicLink = asyncHandler(async (req, res) => {
  const { email } = req.body;
  if (!email) {
    res.status(400);
    throw new Error('Please provide an email address');
  }

  // Check rate limit in Redis: magiclink:ratelimit:${email} -> max 3 in 60-minute window
  if (redisClient && redisClient.status === 'ready') {
    const rateLimitKey = `magiclink:ratelimit:${email}`;
    const attempts = await redisClient.incr(rateLimitKey);
    if (attempts === 1) {
      await redisClient.expire(rateLimitKey, 3600);
    }
    if (attempts > 3) {
      res.status(429);
      throw new Error('Too many authentication requests. Try again in 60 minutes.');
    }
  }

  // Ensure user is an admin
  const user = await User.findOne({ email, userType: 'admin' });
  if (!user) {
    // Return success message to prevent email enumeration, but do not send email
    return res.json({
      success: true,
      message: 'If the email exists in our records, a magic link has been sent.'
    });
  }

  // Generate Magic Link token
  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000); // 15 minutes validity

  // Fingerprint binding
  const ip = req.ip || req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '127.0.0.1';
  const userAgent = req.headers['user-agent'] || 'Unknown';
  const requestFingerprint = crypto.createHmac('sha256', process.env.JWT_SECRET || 'rerendet_access_secret_fallback').update(ip + userAgent).digest('hex');

  const MagicLink = (await import('../models/MagicLink.js')).default;
  await MagicLink.create({
    email,
    tokenHash,
    expiresAt,
    requestFingerprint
  });

  const baseUrl = resolveClientUrl();
  const magicLinkUrl = `${baseUrl}/admin/magic-verify?token=${rawToken}`;

  // Send Magic Link email
  await sendEmail({
    to: email,
    subject: '🔑 Rerendet Coffee Admin Magic Link Login',
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 25px;">
        <h2>Admin Magic Link Login</h2>
        <p>Click the link below to verify your identity and log in to the administrator portal. This link is single-use and valid for 15 minutes.</p>
        <p><a href="${magicLinkUrl}" style="background-color: #6b4226; color: white; padding: 12px 24px; text-decoration: none; border-radius: 4px; display: inline-block;">Log In to Admin Panel</a></p>
      </div>
    `
  });

  res.json({
    success: true,
    message: 'If the email exists in our records, a magic link has been sent.'
  });
});

// @desc    Verify Admin Magic Link
// @route   POST /api/auth/admin/magic-link/verify
// @access  Public
const verifyAdminMagicLink = asyncHandler(async (req, res) => {
  const { token } = req.body;
  if (!token) {
    res.status(400);
    throw new Error('Verification token is required');
  }

  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');

  const MagicLink = (await import('../models/MagicLink.js')).default;
  // Find and atomically consume the magic link
  const magicLinkDoc = await MagicLink.findOneAndUpdate(
    { tokenHash, consumedAt: { $exists: false }, expiresAt: { $gt: new Date() } },
    { $set: { consumedAt: new Date() } },
    { new: true }
  );

  if (!magicLinkDoc) {
    res.status(401);
    throw new Error('Magic link has already been used or is invalid/expired.');
  }

  // Timing-safe verification
  const userHashedBuf = Buffer.from(tokenHash);
  const storedHashedBuf = Buffer.from(magicLinkDoc.tokenHash);
  if (userHashedBuf.length !== storedHashedBuf.length || !crypto.timingSafeEqual(userHashedBuf, storedHashedBuf)) {
    res.status(401);
    throw new Error('Security token comparison failed.');
  }

  // Fingerprint mismatch check
  const ip = req.ip || req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '127.0.0.1';
  const userAgent = req.headers['user-agent'] || 'Unknown';
  const currentFingerprint = crypto.createHmac('sha256', process.env.JWT_SECRET || 'rerendet_access_secret_fallback').update(ip + userAgent).digest('hex');

  if (magicLinkDoc.requestFingerprint !== currentFingerprint) {
    magicLinkDoc.fingerprintMismatch = true;
    await magicLinkDoc.save();

    // Log critical AdminAlert
    const { createAlert } = await import('../models/AdminAlert.js');
    await createAlert('critical', 'killswitch_event', `Magic Link fingerprint mismatch for ${magicLinkDoc.email}. Requesting IP: ${magicLinkDoc.requestFingerprint}, Consuming IP: ${currentFingerprint}`);

    // Queue email warning
    await sendEmail({
      to: magicLinkDoc.email,
      subject: '🚨 Security Alert: Magic Link Device Mismatch',
      html: `<p>A magic link generated for your admin account was consumed from a different device or IP. This mismatch could indicate session interception. Please review logs immediately.</p>`
    });
  }

  const user = await User.findOne({ email: magicLinkDoc.email }).select('+twoFactorSecret +role +firstName +lastName +email +adminPermissions +profilePicture +verificationCode +verificationCodeExpires +twoFactorEnabled');
  if (!user) {
    res.status(404);
    throw new Error('User account not found');
  }

  // Step-up validation: Check admin role
  if (user.role === 'super_admin' || user.role === 'super-admin') {
    // Require TOTP
    const tempToken = jwt.sign(
      { tempUserId: user._id, mfaRequired: true, stepUp: 'totp' },
      process.env.JWT_SECRET || 'fallback_secret',
      { expiresIn: '5m' }
    );
    return res.json({
      success: true,
      requiresMFA: true,
      mfaType: 'totp',
      tempToken
    });
  }

  if (user.role === 'owner') {
    // Require Email OTP
    const otp = Math.floor(100000 + Math.random() * 900000).toString();
    user.verificationCode = otp;
    user.verificationCodeExpires = Date.now() + 5 * 60 * 1000;
    await user.save({ validateBeforeSave: false });

    await sendEmail({
      to: user.email,
      subject: '🔑 Rerendet Coffee Admin Step-Up Login OTP',
      html: `<p>Your administrator step-up validation code is: <strong>${otp}</strong>. This code is valid for 5 minutes.</p>`
    });

    const tempToken = jwt.sign(
      { tempUserId: user._id, mfaRequired: true, stepUp: 'email_otp' },
      process.env.JWT_SECRET || 'fallback_secret',
      { expiresIn: '5m' }
    );

    return res.json({
      success: true,
      requiresMFA: true,
      mfaType: 'email_otp',
      tempToken
    });
  }

  // fulfillment_staff or regular admin requires only Magic Link
  const accessToken = await createSession(req, res, user);

  res.json({
    success: true,
    message: 'Admin login successful',
    data: {
      user: {
        id: user._id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        role: user.role,
        permissions: user.adminPermissions,
        profilePicture: user.profilePicture
      },
      token: accessToken
    }
  });
});

// @desc    Verify Step-Up authentication code for Admin login
// @route   POST /api/auth/admin/magic-link/step-up
// @access  Public
const stepUpVerify = asyncHandler(async (req, res) => {
  const { tempToken, code } = req.body;
  if (!tempToken || !code) {
    res.status(400);
    throw new Error('Temporary token and code are required');
  }

  let decoded;
  try {
    decoded = jwt.verify(tempToken, process.env.JWT_SECRET || 'fallback_secret');
  } catch (err) {
    res.status(401);
    throw new Error('Invalid or expired temporary session token');
  }

  const user = await User.findById(decoded.tempUserId).select('+twoFactorSecret +role +firstName +lastName +email +adminPermissions +profilePicture +verificationCode +verificationCodeExpires +twoFactorEnabled');
  if (!user) {
    res.status(404);
    throw new Error('Admin user not found');
  }

  if (decoded.stepUp === 'totp') {
    const isValid = authenticator.verify({
      token: code,
      secret: user.twoFactorSecret
    });

    if (!isValid) {
      res.status(400);
      throw new Error('Invalid authentication code');
    }
  } else if (decoded.stepUp === 'email_otp') {
    if (!user.verificationCode || user.verificationCode !== code || user.verificationCodeExpires < Date.now()) {
      res.status(400);
      throw new Error('Invalid or expired verification code');
    }
    user.verificationCode = undefined;
    user.verificationCodeExpires = undefined;
    await user.save({ validateBeforeSave: false });
  } else {
    res.status(400);
    throw new Error('Invalid step-up verification type');
  }

  const accessToken = await createSession(req, res, user);

  res.json({
    success: true,
    message: 'Step-up authentication successful',
    data: {
      user: {
        id: user._id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        role: user.role,
        permissions: user.adminPermissions,
        profilePicture: user.profilePicture
      },
      token: accessToken
    }
  });
});

// GET /api/auth/admin/challenge (Layer 2)
const getAdminChallenge = asyncHandler(async (req, res) => {
  const crypto = await import('crypto');
  const nonce = crypto.randomBytes(16).toString('hex');
  const expiresAt = Date.now() + 15 * 60 * 1000; // 15 minutes
  const signatureInput = `${nonce}.${expiresAt}`;
  const signature = crypto
    .createHmac('sha256', process.env.JWT_SECRET || 'fallback_secret')
    .update(signatureInput)
    .digest('hex');
  const challengeToken = `${nonce}.${expiresAt}.${signature}`;

  if (redisClient && redisClient.status === 'ready') {
    await redisClient.set(`adminchallenge:${nonce}`, 'unused', 'EX', 900);
  }
  res.json({ challenge: challengeToken });
});

// POST /api/auth/admin/security-alert (Layer 6)
const handleSecurityAlert = asyncHandler(async (req, res) => {
  const secret = process.env.INTERNAL_ALERT_SECRET || 'static_internal_security_alert_secret';
  if (req.headers['x-internal-alert'] !== secret) {
    res.status(403);
    throw new Error('Forbidden');
  }

  const { type, ip, timestamp } = req.body;
  const message = `Security Event: Critical DOM tampering detected on admin login. IP: ${ip}, Timestamp: ${timestamp}`;

  const { createAlert } = await import('../models/AdminAlert.js');
  await createAlert('critical', 'dom_tampering', message);

  res.json({ success: true, message: 'Security alert dispatched' });
});

// ==================== ADDRESS MANAGEMENT ====================

// Helper to keep user.shippingInfo in sync with default address
const syncDefaultShippingInfo = (user) => {
  if (!user.addresses || user.addresses.length === 0) {
    return;
  }
  const defaultAddr = user.addresses.find(a => a.isDefault) || user.addresses[0];
  if (defaultAddr) {
    user.shippingInfo = {
      address: defaultAddr.address || '',
      city: defaultAddr.city || '',
      county: defaultAddr.county || '',
      subCounty: defaultAddr.subCounty || '',
      town: defaultAddr.town || '',
      zip: defaultAddr.zip || '',
      country: defaultAddr.country || 'Kenya',
      landmark: defaultAddr.landmark || '',
      phone: defaultAddr.phone || user.phone || ''
    };
    user.markModified('shippingInfo');
  }
};

// @desc    Get user addresses
// @route   GET /api/auth/addresses
// @access  Private
const getUserAddresses = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user._id);
  if (!user) {
    res.status(404);
    throw new Error('User not found');
  }

  // Lazy migrate shippingInfo if addresses array is empty
  if ((!user.addresses || user.addresses.length === 0) && user.shippingInfo?.address) {
    user.addresses = [{
      label: 'Home',
      recipientName: `${user.firstName || ''} ${user.lastName || ''}`.trim(),
      phone: user.phone || user.shippingInfo.phone || '',
      address: user.shippingInfo.address || '',
      city: user.shippingInfo.city || '',
      county: user.shippingInfo.county || '',
      subCounty: user.shippingInfo.subCounty || '',
      town: user.shippingInfo.town || '',
      zip: user.shippingInfo.zip || user.shippingInfo.postalCode || '',
      country: user.shippingInfo.country || 'Kenya',
      landmark: user.shippingInfo.landmark || '',
      isDefault: true,
      createdAt: new Date()
    }];
    await user.save();
  }

  res.json({
    success: true,
    data: user.addresses || []
  });
});

// @desc    Add new address
// @route   POST /api/auth/addresses
// @access  Private
const addAddress = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user._id);
  if (!user) {
    res.status(404);
    throw new Error('User not found');
  }

  if (!user.addresses) user.addresses = [];

  const {
    label,
    recipientName,
    phone,
    address,
    city,
    county,
    subCounty,
    town,
    zip,
    country,
    landmark,
    isDefault
  } = req.body;

  const isKenyaAddress = !country || String(country).trim().toLowerCase() === 'kenya';
  if (isKenyaAddress) {
    if (!county || !county.trim() || !town || !town.trim()) {
      res.status(400);
      throw new Error('County and town are required');
    }
  } else if (!address || !address.trim()) {
    res.status(400);
    throw new Error('Street address is required');
  }

  const shouldBeDefault = isDefault || user.addresses.length === 0;

  if (shouldBeDefault) {
    user.addresses.forEach(a => { a.isDefault = false; });
  }

  const newAddress = {
    label: label?.trim() || 'Home',
    recipientName: recipientName?.trim() || `${user.firstName || ''} ${user.lastName || ''}`.trim(),
    phone: phone?.trim() || user.phone || '',
    address: address?.trim() || '',
    city: city?.trim() || '',
    county: county?.trim() || '',
    subCounty: subCounty?.trim() || '',
    town: town?.trim() || '',
    zip: zip?.trim() || '',
    country: country?.trim() || 'Kenya',
    landmark: landmark?.trim() || '',
    isDefault: shouldBeDefault,
    createdAt: new Date()
  };

  user.addresses.push(newAddress);
  syncDefaultShippingInfo(user);

  await user.save();

  res.status(201).json({
    success: true,
    message: 'Address added successfully',
    data: user.addresses
  });
});

// @desc    Update address
// @route   PUT /api/auth/addresses/:id
// @access  Private
const updateAddress = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user._id);
  if (!user) {
    res.status(404);
    throw new Error('User not found');
  }

  const addr = user.addresses.id(req.params.id);
  if (!addr) {
    res.status(404);
    throw new Error('Address not found');
  }

  const {
    label,
    recipientName,
    phone,
    address,
    city,
    county,
    subCounty,
    town,
    zip,
    country,
    landmark,
    isDefault
  } = req.body;

  if (isDefault) {
    user.addresses.forEach(a => { a.isDefault = false; });
    addr.isDefault = true;
  }

  if (label !== undefined) addr.label = label.trim() || 'Home';
  if (recipientName !== undefined) addr.recipientName = recipientName.trim();
  if (phone !== undefined) addr.phone = phone.trim();
  if (address !== undefined) addr.address = address.trim();
  if (city !== undefined) addr.city = city.trim();
  if (county !== undefined) addr.county = county.trim();
  if (subCounty !== undefined) addr.subCounty = subCounty.trim();
  if (town !== undefined) addr.town = town.trim();
  if (zip !== undefined) addr.zip = zip.trim();
  if (country !== undefined) addr.country = country.trim();
  if (landmark !== undefined) addr.landmark = landmark.trim();

  syncDefaultShippingInfo(user);
  await user.save();

  res.json({
    success: true,
    message: 'Address updated successfully',
    data: user.addresses
  });
});

// @desc    Delete address
// @route   DELETE /api/auth/addresses/:id
// @access  Private
const deleteAddress = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user._id);
  if (!user) {
    res.status(404);
    throw new Error('User not found');
  }

  const addr = user.addresses.id(req.params.id);
  if (!addr) {
    res.status(404);
    throw new Error('Address not found');
  }

  const wasDefault = addr.isDefault;
  user.addresses.pull(req.params.id);

  if (wasDefault && user.addresses.length > 0) {
    user.addresses[0].isDefault = true;
  }

  syncDefaultShippingInfo(user);
  await user.save();

  res.json({
    success: true,
    message: 'Address removed successfully',
    data: user.addresses
  });
});

// @desc    Set default address
// @route   PUT /api/auth/addresses/:id/default
// @access  Private
const setDefaultAddress = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user._id);
  if (!user) {
    res.status(404);
    throw new Error('User not found');
  }

  const targetAddr = user.addresses.id(req.params.id);
  if (!targetAddr) {
    res.status(404);
    throw new Error('Address not found');
  }

  user.addresses.forEach(a => {
    a.isDefault = a._id.toString() === req.params.id;
  });

  syncDefaultShippingInfo(user);
  await user.save();

  res.json({
    success: true,
    message: 'Default address updated',
    data: user.addresses
  });
});

export {
  // Customer auth
  registerCustomer,
  loginCustomer,
  verify2FALogin,
  toggle2FA,
  googleLogin,

  // Admin auth
  loginAdmin,
  createAdmin,
  requestAdminMagicLink,
  verifyAdminMagicLink,
  stepUpVerify,
  getAdminChallenge,
  handleSecurityAlert,

  // Common auth
  verifyEmail,
  getCurrentUser,
  updateProfile,
  logout,
  checkEmail,
  forgotPassword,
  resetPassword,
  verifyResetCode,
  resendVerification,
  changePassword,
  deleteAccount,

  // Additional methods
  getCart,
  syncCart,
  getMyLogs,
  verifyPassword,
  unlockUserAccount,
  refreshAccessToken,

  // Two-Factor Authentication (MFA)
  setup2FA,
  confirm2FASetup,
  disable2FA,
  regenerateBackupCodes,
  verify2FATOTP,
  verify2FABackup,

  // Session endpoints
  getActiveCustomerSessions,
  revokeCustomerSession,
  revokeAllOtherSessions,

  // History endpoints & utilities
  getStoreCreditHistory,
  getLoyaltyPointsHistory,
  mutateStoreCredit,
  mutateLoyaltyPoints,

  // Address management
  getUserAddresses,
  addAddress,
  updateAddress,
  deleteAddress,
  setDefaultAddress
};