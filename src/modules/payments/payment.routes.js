const express = require('express');
const { Router } = require('express');
const { getConfig } = require('../../config/env');
const AppError = require('../../utils/AppError');
const { validate } = require('../../utils/validation');
const { anyEvent, paymentSucceeded } = require('./payment.schema');
const { recordPayment } = require('./payment.service');
const { verifySignature } = require('./signature');

// Mounted before express.json(): the signature covers the exact bytes sent,
// and parsing/re-serializing JSON could change them.
const paymentRoutes = Router();
const rawBody = express.raw({ type: () => true });

paymentRoutes.post('/api/payments/webhook', rawBody, async (req, res) => {
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  verifySignature(getConfig().webhookSecret, req.get('x-signature'), raw);

  let event;
  try {
    event = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new AppError('The body is not valid JSON', 400, 'INVALID_JSON');
  }

  const { type } = validate(anyEvent, event);
  const result =
    type === 'payment.succeeded'
      ? await recordPayment(validate(paymentSucceeded, event))
      : 'ignored';
  res.json({ received: true, result });
});

module.exports = { paymentRoutes };
