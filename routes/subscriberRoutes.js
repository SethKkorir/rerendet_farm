// routes/subscriberRoutes.js
import express from 'express';
import {
    subscribe,
    getUnsubscribeInfo,
    unsubscribe,
    oneClickUnsubscribe,
    resubscribe,
    getAllSubscribers,
    sendNewsletter
} from '../controllers/subscriberController.js';
import { protect, admin } from '../middleware/authMiddleware.js';

const router = express.Router();

router.post('/subscribe', subscribe);
router.get('/unsubscribe-info', getUnsubscribeInfo);
router.post('/unsubscribe', unsubscribe);
router.post('/one-click-unsubscribe', oneClickUnsubscribe);
router.post('/resubscribe', resubscribe);

// Admin routes
router.get('/', protect, admin, getAllSubscribers);
router.post('/send', protect, admin, sendNewsletter);

export default router;
