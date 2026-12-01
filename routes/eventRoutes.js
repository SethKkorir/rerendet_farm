import express from 'express';
import { createEvent } from '../controllers/funnelController.js';
import { eventLimiter } from '../middleware/checkoutRateLimit.js';

const router = express.Router();

router.post('/', eventLimiter, createEvent);

export default router;
