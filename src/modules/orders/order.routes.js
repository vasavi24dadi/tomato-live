const { Router } = require('express');
const { z } = require('zod');
const { currentUser, requireAuth, requireRole } = require('../../middleware/auth');
const AppError = require('../../utils/AppError');
const { idParams, validate } = require('../../utils/validation');
const {
  createOrderBody,
  idempotencyKey,
  listQuery,
  normalizeOrderBody,
  statusBody,
} = require('./order.schema');
const {
  changeStatus,
  createOrder,
  getOrder,
  listOrders,
} = require('./order.service');

const keyHeader = z.object({ 'Idempotency-Key': idempotencyKey });

function orderRoutes({ evalHooks }) {
  const body = createOrderBody({ evalHooks });
  const router = Router();

  router.post('/api/orders', requireAuth, requireRole('customer'), async (req, res) => {
    const key = req.get('idempotency-key');
    if (key === undefined) {
      throw new AppError(
        'Send an Idempotency-Key header: a new random value per order, reused when retrying it',
        400,
        'IDEMPOTENCY_KEY_REQUIRED'
      );
    }
    validate(keyHeader, { 'Idempotency-Key': key });
    const input = validate(body, normalizeOrderBody(req.body));
    const { order, replayed } = await createOrder(currentUser(req).id, key, input);
    if (replayed) res.set('Idempotent-Replayed', 'true');
    res.status(201).json(order);
  });

  router.get('/api/orders', requireAuth, async (req, res) => {
    const query = validate(listQuery, req.query);
    res.json({ orders: await listOrders(currentUser(req), query) });
  });

  router.get('/api/orders/:id', requireAuth, async (req, res) => {
    const { id } = validate(idParams, req.params);
    res.json(await getOrder(currentUser(req), id));
  });

  router.post('/api/orders/:id/status', requireAuth, async (req, res) => {
    const { id } = validate(idParams, req.params);
    const input = validate(statusBody, req.body);
    res.json(await changeStatus(currentUser(req), id, input));
  });

  return router;
}

module.exports = { orderRoutes };
