const { z } = require('zod');
const { id, isObject } = require('../../utils/validation');
const { orderStatus } = require('../orders/order.schema');
const { DELAY_REASONS } = require('./delay');

const askBody = z.object({
  question: z.string().trim().min(1).max(500),
  order_id: id.optional(),
});

/** Accept common spellings, as for orders. */
const normalizeAskBody = (body) =>
  isObject(body)
    ? {
        question: body.question ?? body.message ?? body.query ?? body.text,
        order_id: body.order_id ?? body.orderId ?? undefined,
      }
    : body;

const delayReason = z.enum(DELAY_REASONS);

const supportAnswer = z.object({
  answer: z.string(),
  order_id: id.nullable(),
  status: orderStatus.nullable(),
  eta_seconds: z.number().int().nullable(),
  delay_reason: delayReason.nullable(),
  source: z.enum(['ai', 'template']),
});

const lateOrder = z.object({
  order_id: id,
  status: orderStatus,
  late_seconds: z.number().int(),
  delay_reason: delayReason,
  explanation: z.string(),
  promised_at: z.iso.datetime(),
});

module.exports = { askBody, normalizeAskBody, supportAnswer, lateOrder, delayReason };
