import asyncHandler from 'express-async-handler';
import FunnelEvent, { FUNNEL_EVENT_NAMES } from '../models/FunnelEvent.js';

const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{12,64}$/;
const OBJECT_ID_PATTERN = /^[a-f\d]{24}$/i;

export const validateFunnelEventPayload = (payload = {}) => {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw Object.assign(new Error('Invalid event payload.'), { statusCode: 400 });
  }

  // Strictly reject any payload attempting to pass PII or arbitrary fields
  const allowedKeys = new Set(['sessionId', 'event', 'productId']);
  for (const key of Object.keys(payload)) {
    if (!allowedKeys.has(key)) {
      throw Object.assign(new Error(`Disallowed field in funnel event: ${key}`), { statusCode: 400 });
    }
  }

  const sessionId = String(payload.sessionId || '').trim();
  if (!SESSION_ID_PATTERN.test(sessionId)) {
    throw Object.assign(new Error('Valid sessionId is required.'), { statusCode: 400 });
  }

  // Ensure sessionId does not look like a phone number or email
  if (/^(?:\+?254|0)?[17]\d{8}$/.test(sessionId) || sessionId.includes('@')) {
    throw Object.assign(new Error('Personal identifiers are not allowed in sessionId.'), { statusCode: 400 });
  }

  const event = String(payload.event || '').trim();
  if (!FUNNEL_EVENT_NAMES.includes(event)) {
    throw Object.assign(new Error('Invalid funnel event type.'), { statusCode: 400 });
  }

  let productId;
  if (payload.productId !== undefined && payload.productId !== null && payload.productId !== '') {
    const rawProductId = String(payload.productId).split('|')[0].trim();
    if (!OBJECT_ID_PATTERN.test(rawProductId)) {
      throw Object.assign(new Error('Invalid productId.'), { statusCode: 400 });
    }
    productId = rawProductId;
  }

  return {
    sessionId,
    event,
    ...(productId ? { productId } : {}),
    at: new Date()
  };
};

export const recordFunnelEvent = async ({ sessionId, event, productId }) => {
  try {
    const doc = validateFunnelEventPayload({ sessionId, event, productId });
    return await FunnelEvent.create(doc);
  } catch (err) {
    // Non-blocking for server-side callers if sessionId wasn't supplied
    return null;
  }
};

export const createEvent = asyncHandler(async (req, res) => {
  try {
    const cleanDoc = validateFunnelEventPayload(req.body);
    await FunnelEvent.create(cleanDoc);
    return res.status(201).json({ success: true });
  } catch (error) {
    const status = error.statusCode || 400;
    return res.status(status).json({
      success: false,
      message: error.message || 'Invalid funnel event'
    });
  }
});

export const computeFunnelSummary = (events = [], fromDate, toDate) => {
  const dailyMap = new Map();
  const sessionsByStep = new Map(FUNNEL_EVENT_NAMES.map((step) => [step, new Set()]));
  const totalCounts = Object.fromEntries(FUNNEL_EVENT_NAMES.map((step) => [step, 0]));

  for (const row of events) {
    const step = row.event;
    if (!FUNNEL_EVENT_NAMES.includes(step)) continue;
    const dateKey = new Date(row.at || Date.now()).toISOString().slice(0, 10);

    if (!dailyMap.has(dateKey)) {
      dailyMap.set(dateKey, Object.fromEntries(FUNNEL_EVENT_NAMES.map((s) => [s, 0])));
    }
    dailyMap.get(dateKey)[step] += 1;
    totalCounts[step] += 1;
    if (row.sessionId) {
      sessionsByStep.get(step).add(String(row.sessionId));
    }
  }

  const daily = Array.from(dailyMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, counts]) => ({ date, ...counts }));

  const conversionSteps = [
    'product_viewed',
    'cart_viewed',
    'checkout_started',
    'details_completed',
    'payment_requested',
    'payment_succeeded'
  ];

  const steps = conversionSteps.map((step, index) => {
    const uniqueSessions = sessionsByStep.get(step)?.size || 0;
    const totalEvents = totalCounts[step] || 0;
    const prevStep = index > 0 ? conversionSteps[index - 1] : null;
    const prevSessions = prevStep ? (sessionsByStep.get(prevStep)?.size || 0) : uniqueSessions;
    const firstSessions = sessionsByStep.get(conversionSteps[0])?.size || 0;

    const stepConversionPct = index === 0
      ? 100
      : prevSessions > 0
        ? Number(((uniqueSessions / prevSessions) * 100).toFixed(1))
        : 0;

    const overallConversionPct = firstSessions > 0
      ? Number(((uniqueSessions / firstSessions) * 100).toFixed(1))
      : 0;

    const dropOffPct = index === 0
      ? 0
      : prevSessions > 0
        ? Number((100 - stepConversionPct).toFixed(1))
        : 0;

    return {
      event: step,
      totalEvents,
      uniqueSessions,
      previousStep: prevStep,
      stepConversionPct,
      dropOffPct,
      overallConversionPct
    };
  });

  return {
    from: fromDate ? new Date(fromDate).toISOString() : null,
    to: toDate ? new Date(toDate).toISOString() : null,
    totals: totalCounts,
    uniqueSessions: Object.fromEntries(
      FUNNEL_EVENT_NAMES.map((step) => [step, sessionsByStep.get(step)?.size || 0])
    ),
    steps,
    daily
  };
};

export const getAdminFunnel = asyncHandler(async (req, res) => {
  const now = new Date();
  const defaultFrom = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

  const fromDate = req.query.from ? new Date(String(req.query.from)) : defaultFrom;
  const toDate = req.query.to ? new Date(String(req.query.to)) : now;

  if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime())) {
    return res.status(400).json({
      success: false,
      message: 'Invalid date range parameters.'
    });
  }

  // If toDate is a date-only string like YYYY-MM-DD, include the entire day
  if (typeof req.query.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.to.trim())) {
    toDate.setUTCHours(23, 59, 59, 999);
  }

  const events = await FunnelEvent.find({
    at: { $gte: fromDate, $lte: toDate }
  })
    .select('sessionId event at -_id')
    .lean();

  const summary = computeFunnelSummary(events, fromDate, toDate);

  return res.json({
    success: true,
    data: summary
  });
});
