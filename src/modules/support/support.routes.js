const { Router } = require('express');
const { currentUser, requireAuth, requireRole } = require('../../middleware/auth');
const { limitQuestions } = require('../../middleware/rateLimit');
const { getConfig } = require('../../config/env');
const { pool } = require('../../config/db');
const { validate } = require('../../utils/validation');
const { lateOrders } = require('./facts');
const { gemini } = require('./gemini');
const { askBody, normalizeAskBody } = require('./support.schema');
const { answerQuestion } = require('./support.service');

function supportRoutes(options = {}) {
  const config = getConfig();
  const configured = config.geminiApiKey
    ? gemini({ apiKey: config.geminiApiKey, models: config.geminiModels })
    : null;
  const askModel =
    Object.prototype.hasOwnProperty.call(options, 'askModel')
      ? options.askModel
      : configured;
  const timeoutMs = options.timeoutMs ?? config.aiTimeoutMs;
  const router = Router();

  router.post(
    '/api/support/ask',
    requireAuth,
    requireRole('customer'),
    limitQuestions,
    async (req, res) => {
      const input = validate(askBody, normalizeAskBody(req.body));
      res.json(
        await answerQuestion(pool, currentUser(req).id, input, askModel, timeoutMs)
      );
    }
  );

  router.get('/api/ops/late-orders', requireAuth, requireRole('admin'), async (_req, res) => {
    const late = await lateOrders();
    res.json({
      orders: late.map((o) => ({
        order_id: o.id,
        status: o.facts.status,
        late_seconds: o.lateSeconds,
        delay_reason: o.reason,
        explanation: o.facts.why_late,
        promised_at: o.promised_at,
      })),
    });
  });

  return router;
}

module.exports = { supportRoutes };
