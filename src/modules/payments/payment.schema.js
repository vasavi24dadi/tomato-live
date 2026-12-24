const { z } = require('zod');
const { id } = require('../../utils/validation');

// Every event has these two fields. Read them first so unhandled event types
// can be acknowledged without requiring provider-specific data.
const anyEvent = z.object({
  id: z.string().min(1).max(255),
  type: z.string().min(1),
});

const paymentSucceeded = z.object({
  id: anyEvent.shape.id,
  type: z.literal('payment.succeeded'),
  data: z.object({
    order_id: id,
    amount: z.number().int().min(0),
  }),
});

const webhookResult = z.enum([
  'accepted',
  'duplicate',
  'already_paid',
  'refund_due',
  'ignored',
]);

const webhookReply = z.object({
  received: z.literal(true),
  result: webhookResult,
});

module.exports = { anyEvent, paymentSucceeded, webhookResult, webhookReply };
