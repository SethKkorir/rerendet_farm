// utils/orderEvents.js — Real-Time Order Event Emitter for SSE Stream
import { EventEmitter } from 'events';

class OrderEventsEmitter extends EventEmitter {}

export const orderEvents = new OrderEventsEmitter();
orderEvents.setMaxListeners(300);

/**
 * Emit an order update event to all active real-time subscribers
 * @param {Object} order - Updated Mongoose order document or plain object
 */
export const broadcastOrderUpdate = (order) => {
  if (!order) return;
  try {
    orderEvents.emit('orderUpdated', order);
  } catch (err) {
    console.error('Failed to broadcast order update:', err.message);
  }
};
