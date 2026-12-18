// controllers/subscriberController.js
import mongoose from 'mongoose';
import Subscriber from '../models/Subscriber.js';
import User from '../models/User.js';
import Campaign from '../models/Campaign.js';
import sendEmail from '../utils/sendEmail.js';
import { getNewsletterWelcomeEmail, getNewsletterEmail } from '../utils/emailTemplates.js';
import {
    verifyUnsubscribeToken,
    normalizeEmail,
    maskEmail
} from '../utils/unsubscribeToken.js';

// Shared helper to apply opt-out across Subscriber, User, and Campaign stats
const applyMarketingUnsubscribe = async ({ email, campaignId = null }) => {
    const normalizedEmail = normalizeEmail(email);
    const now = new Date();

    const existingSub = await Subscriber.findOne({ email: normalizedEmail });
    const wasSubscribed = existingSub ? existingSub.isSubscribed !== false : true;

    await Subscriber.findOneAndUpdate(
        { email: normalizedEmail },
        {
            $set: {
                isSubscribed: false,
                unsubscribedAt: now
            },
            $setOnInsert: {
                email: normalizedEmail,
                subscribedAt: now
            }
        },
        { upsert: true, new: true }
    );

    await User.updateMany(
        { email: normalizedEmail },
        { $set: { marketingOptOut: true, marketingOptOutAt: now } }
    );

    if (wasSubscribed && campaignId && mongoose.Types.ObjectId.isValid(campaignId)) {
        await Campaign.findByIdAndUpdate(campaignId, {
            $inc: { 'stats.unsubscribes': 1 }
        }).catch(() => { });
    }

    return { email: normalizedEmail, wasSubscribed };
};

// Shared helper to re-subscribe an email
const applyMarketingResubscribe = async (email) => {
    const normalizedEmail = normalizeEmail(email);
    const now = new Date();

    await Subscriber.findOneAndUpdate(
        { email: normalizedEmail },
        {
            $set: {
                isSubscribed: true,
                subscribedAt: now,
                unsubscribedAt: null
            },
            $setOnInsert: {
                email: normalizedEmail
            }
        },
        { upsert: true, new: true }
    );

    await User.updateMany(
        { email: normalizedEmail },
        { $set: { marketingOptOut: false, marketingOptOutAt: null } }
    );

    return { email: normalizedEmail };
};

// @desc    Subscribe to newsletter
// @route   POST /api/newsletter/subscribe
// @access  Public
export const subscribe = async (req, res, next) => {
    try {
        const { email } = req.body;

        if (!email || !email.includes('@')) {
            return res.status(400).json({ success: false, message: 'Please enter a valid email address' });
        }

        const normalizedEmail = normalizeEmail(email);

        // Check if subscriber exists
        let subscriber = await Subscriber.findOne({ email: normalizedEmail });

        if (subscriber) {
            if (subscriber.isSubscribed) {
                return res.status(400).json({ success: false, message: 'You are already subscribed to our newsletter' });
            } else {
                // Reactivate subscription
                subscriber.isSubscribed = true;
                subscriber.subscribedAt = Date.now();
                subscriber.unsubscribedAt = null;
                await subscriber.save();
            }
        } else {
            // Create new subscriber
            subscriber = await Subscriber.create({ email: normalizedEmail });

            // Send welcome email
            try {
                const welcomeEmail = getNewsletterWelcomeEmail();
                await sendEmail({
                    email: subscriber.email,
                    subject: 'Welcome to Rerendet Coffee Journey',
                    html: welcomeEmail,
                    category: 'marketing'
                });
            } catch (emailError) {
                console.error('Failed to send welcome email:', emailError);
                // Continue execution, don't fail subscription
            }
        }

        // Sync User opt-in state if an account exists with this email
        await User.updateMany(
            { email: normalizedEmail },
            { $set: { marketingOptOut: false, marketingOptOutAt: null } }
        ).catch(() => { });

        res.status(201).json({
            success: true,
            message: 'Successfully subscribed to the newsletter!'
        });
    } catch (error) {
        if (error.code === 11000) {
            return res.status(400).json({ success: false, message: 'This email is already subscribed.' });
        }
        next(error);
    }
};

// @desc    Inspect signed unsubscribe token & current status
// @route   GET /api/newsletter/unsubscribe-info?token=...
// @access  Public
export const getUnsubscribeInfo = async (req, res, next) => {
    try {
        const token = req.query?.token;
        const decoded = verifyUnsubscribeToken(token);

        if (!decoded) {
            return res.status(400).json({
                success: false,
                message: 'This unsubscribe link is invalid or has expired.'
            });
        }

        const [subscriber, user] = await Promise.all([
            Subscriber.findOne({ email: decoded.email }).select('isSubscribed unsubscribedAt').lean(),
            User.findOne({ email: decoded.email }).select('marketingOptOut').lean()
        ]);

        const isUnsubscribed =
            (subscriber && subscriber.isSubscribed === false) ||
            (user && user.marketingOptOut === true);

        res.status(200).json({
            success: true,
            data: {
                maskedEmail: maskEmail(decoded.email),
                category: decoded.category,
                isSubscribed: !isUnsubscribed
            }
        });
    } catch (error) {
        next(error);
    }
};

// @desc    Unsubscribe from marketing & newsletter emails
// @route   POST /api/newsletter/unsubscribe
// @access  Public
export const unsubscribe = async (req, res, next) => {
    try {
        const { token, email } = req.body || {};

        let targetEmail = null;
        let campaignId = null;

        if (token) {
            const decoded = verifyUnsubscribeToken(token);
            if (!decoded) {
                return res.status(400).json({
                    success: false,
                    message: 'This unsubscribe link is invalid or has expired.'
                });
            }
            targetEmail = decoded.email;
            campaignId = decoded.campaignId;
        } else if (email && String(email).includes('@')) {
            targetEmail = normalizeEmail(email);
        } else {
            return res.status(400).json({
                success: false,
                message: 'Please provide a valid unsubscribe token or email address.'
            });
        }

        await applyMarketingUnsubscribe({ email: targetEmail, campaignId });

        res.status(200).json({
            success: true,
            message: 'You have been unsubscribed from marketing and promotional emails.',
            data: {
                maskedEmail: maskEmail(targetEmail),
                isSubscribed: false
            }
        });
    } catch (error) {
        next(error);
    }
};

// @desc    RFC 8058 One-Click Unsubscribe endpoint (used by Gmail, Apple Mail, Yahoo)
// @route   POST /api/newsletter/one-click-unsubscribe?token=...
// @access  Public
export const oneClickUnsubscribe = async (req, res, next) => {
    try {
        const token = req.query?.token || req.body?.token;
        const decoded = verifyUnsubscribeToken(token);

        if (!decoded) {
            return res.status(400).json({
                success: false,
                message: 'Invalid or expired unsubscribe token.'
            });
        }

        await applyMarketingUnsubscribe({
            email: decoded.email,
            campaignId: decoded.campaignId
        });

        res.status(200).json({
            success: true,
            message: 'Successfully unsubscribed.'
        });
    } catch (error) {
        next(error);
    }
};

// @desc    Re-subscribe to marketing & newsletter emails (undo accidental unsubscribe)
// @route   POST /api/newsletter/resubscribe
// @access  Public
export const resubscribe = async (req, res, next) => {
    try {
        const { token, email } = req.body || {};

        let targetEmail = null;
        if (token) {
            const decoded = verifyUnsubscribeToken(token);
            if (!decoded) {
                return res.status(400).json({
                    success: false,
                    message: 'This link is invalid or has expired.'
                });
            }
            targetEmail = decoded.email;
        } else if (email && String(email).includes('@')) {
            targetEmail = normalizeEmail(email);
        } else {
            return res.status(400).json({
                success: false,
                message: 'Please provide a valid token or email address.'
            });
        }

        await applyMarketingResubscribe(targetEmail);

        res.status(200).json({
            success: true,
            message: 'You have been re-subscribed to marketing and promotional emails.',
            data: {
                maskedEmail: maskEmail(targetEmail),
                isSubscribed: true
            }
        });
    } catch (error) {
        next(error);
    }
};

// @desc    Get all subscribers
// @route   GET /api/newsletter
// @access  Private/Admin
export const getAllSubscribers = async (req, res, next) => {
    try {
        const subscribers = await Subscriber.find().sort('-createdAt');
        res.status(200).json({
            success: true,
            count: subscribers.length,
            data: subscribers
        });
    } catch (error) {
        next(error);
    }
};

// @desc    Send newsletter to all active subscribers
// @route   POST /api/newsletter/send
// @access  Private/Admin
export const sendNewsletter = async (req, res, next) => {
    try {
        const { subject, content } = req.body;

        if (!subject || !content) {
            return res.status(400).json({ success: false, message: 'Subject and content are required' });
        }

        // Get active subscribers
        const subscribers = await Subscriber.find({ isSubscribed: true });

        if (subscribers.length === 0) {
            return res.status(400).json({ success: false, message: 'No active subscribers found' });
        }

        // Send emails
        let successCount = 0;
        let skippedCount = 0;
        let failCount = 0;

        const emailPromises = subscribers.map(async (sub) => {
            try {
                const html = getNewsletterEmail(subject, content);
                const result = await sendEmail({
                    email: sub.email,
                    subject: subject,
                    html: html,
                    category: 'marketing'
                });
                if (result?.skipped) {
                    skippedCount++;
                } else {
                    successCount++;
                }
            } catch (err) {
                console.error(`Failed to send to ${sub.email}:`, err);
                failCount++;
            }
        });

        await Promise.all(emailPromises);

        res.status(200).json({
            success: true,
            message: `Newsletter sent successfully`,
            stats: {
                total: subscribers.length,
                sent: successCount,
                skipped: skippedCount,
                failed: failCount
            }
        });
    } catch (error) {
        next(error);
    }
};
