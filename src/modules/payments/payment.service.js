const { tx } = require('../../db/tx');
const AppError = require('../../utils/AppError');
const { emitOrderChange } = require('../orders/order.events');
const { addEvent, lockOrder } = require('../orders/order.queries');
const { applyTransition } = require('../orders/order.service');

/** Applies a verified payment event at most once, however often it is delivered. */
async function recordPayment(event) {
  const { order_id: orderId, amount } = event.data;

  const result = await tx(async (db) => {
    // Same lock as status changes, so payment and cancellation take turns.
    const order = await lockOrder(db, orderId);
    if (!order) throw new AppError('Order not found', 404, 'ORDER_NOT_FOUND');

    const { rowCount } = await db.query(
      `INSERT INTO payment_events (id, type, order_id, amount)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (id) DO NOTHING`,
      [event.id, event.type, orderId, amount]
    );
    if (!rowCount) return 'duplicate';

    if (amount !== Number(order.total)) {
      // Throwing rolls back the event insert, so the id can be retried.
      throw new AppError(
        `The order total is ${Number(order.total)}, not ${amount}`,
        422,
        'AMOUNT_MISMATCH'
      );
    }

    const data = { event_id: event.id, amount };
    if (order.paid_at) {
      await addEvent(db, orderId, 'EXTRA_PAYMENT', data);
      return 'already_paid';
    }

    await db.query('UPDATE orders SET paid_at = now() WHERE id = $1', [orderId]);
    await addEvent(db, orderId, 'PAYMENT_SUCCEEDED', data);

    // Cancelled before money arrived: it stays cancelled and shows refund_due.
    if (order.status !== 'PLACED') return 'refund_due';

    await applyTransition(db, order, 'ACCEPTED', null, { reason: 'Paid' });
    return 'accepted';
  });

  if (result === 'accepted') {
    await emitOrderChange({
      orderId,
      from: 'PLACED',
      to: 'ACCEPTED',
      actorId: null,
      at: new Date(),
    });
  }
  return result;
}

module.exports = { recordPayment };
