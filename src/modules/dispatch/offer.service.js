const { pool } = require('../../config/db');
const { tx } = require('../../db/tx');
const AppError = require('../../utils/AppError');
const { resolveRiderId } = require('../locations/location.service');
const { addEvent, loadItems, lockOrder, toView } = require('../orders/order.queries');

/** The offers this rider can still accept. */
async function listOffers(riderUserId) {
  const riderId = await resolveRiderId(riderUserId);
  if (!riderId) return [];
  const { rows } = await pool.query(
    `SELECT id AS offer_id, order_id
       FROM rider_offers
      WHERE rider_id = $1
        AND status = 'pending'
        AND expires_at > clock_timestamp()
      ORDER BY created_at`,
    [riderId]
  );
  return rows;
}

/**
 * Assigns the order to this rider if the offer is still open and the order is
 * still READY. Repeating an already-accepted offer returns the same order.
 */
async function acceptOffer(riderUserId, offerId) {
  const riderId = await resolveRiderId(riderUserId);
  if (!riderId) throw new AppError('You have no offer with this id', 404, 'OFFER_NOT_FOUND');

  const orderId = await tx(async (db) => {
    const found = await db.query(
      'SELECT order_id FROM rider_offers WHERE id = $1 AND rider_id = $2',
      [offerId, riderId]
    );
    const targetOrderId = found.rows[0]?.order_id;
    if (!targetOrderId) {
      throw new AppError('You have no offer with this id', 404, 'OFFER_NOT_FOUND');
    }

    const locked = await lockOrder(db, targetOrderId);
    if (!locked) throw new AppError('Order not found', 404, 'ORDER_NOT_FOUND');

    const accepted = await db.query(
      `UPDATE rider_offers
          SET status = 'accepted', responded_at = clock_timestamp()
        WHERE id = $1 AND status = 'pending' AND expires_at > clock_timestamp()`,
      [offerId]
    );
    if (!accepted.rowCount) {
      const { rows } = await db.query('SELECT status FROM rider_offers WHERE id = $1', [offerId]);
      if (rows[0]?.status === 'accepted') return targetOrderId; // harmless retry
      throw rows[0]?.status === 'cancelled'
        ? new AppError('This order was cancelled', 409, 'OFFER_CANCELLED')
        : new AppError('This offer has expired', 409, 'OFFER_EXPIRED');
    }

    // The rider's slot was reserved when the offer was sent.
    const updated = await db.query(
      `UPDATE orders
          SET rider_id = $2, assigned_at = clock_timestamp()
        WHERE id = $1 AND status = 'READY' AND rider_id IS NULL
        RETURNING id`,
      [targetOrderId, riderId]
    );
    if (!updated.rows[0]) {
      throw new AppError('This order is no longer available', 409, 'ORDER_UNAVAILABLE');
    }

    await db.query(
      `INSERT INTO order_assignments (order_id, rider_id, status)
       VALUES ($1, $2, 'assigned')`,
      [targetOrderId, riderId]
    );
    await addEvent(
      db,
      targetOrderId,
      'RIDER_ASSIGNED',
      { offer_id: offerId, rider_id: riderId },
      riderId
    );
    return targetOrderId;
  });

  const { rows } = await pool.query('SELECT * FROM orders WHERE id = $1', [orderId]);
  const items = await loadItems(pool, [orderId]);
  return toView(rows[0], items.get(orderId));
}

module.exports = { listOffers, acceptOffer };
