const { getConfig } = require('../../config/env');
const { pool } = require('../../config/db');
const { tx } = require('../../db/tx');
const logger = require('../../utils/logger');
const { nearby } = require('../locations/location.service');
const { addEvent, lockOrder, releaseSlot } = require('../orders/order.queries');

// Locks are always acquired in the order: order -> rider_offers -> rider.
// Each transaction touches one order and one rider, so those locks cannot
// form a cycle. PostgreSQL decisions are authoritative; timers only make
// expiry prompt and the periodic sweep repairs anything missed.

/** Search wider the longer the food has been waiting. */
const radiusKm = (waitedS) => (waitedS < 10 ? 3 : waitedS < 20 ? 5 : 8);

const DONE = { result: 'done' };
const NO_RIDER = { result: 'no_rider' };

class RiderFull extends Error {}

/**
 * Offer a READY, unassigned order to the best available rider nearby.
 * Safe to call repeatedly or concurrently: the database allows at most one
 * pending offer per order and one reserved slot per capacity unit.
 */
async function dispatch(orderId) {
  const { rows } = await pool.query(
    `SELECT r.latitude, r.longitude,
            extract(epoch FROM now() - coalesce(o.ready_at, o.created_at))::float AS waited
       FROM orders o
       JOIN restaurants r ON r.id = o.restaurant_id
      WHERE o.id = $1 AND o.status = 'READY' AND o.rider_id IS NULL`,
    [orderId]
  );
  const order = rows[0];
  if (!order) return DONE;

  const shopLat = Number(order.latitude);
  const shopLng = Number(order.longitude);
  const near = await nearby(shopLat, shopLng, radiusKm(order.waited));
  return offerToBest(orderId, near);
}

/** Riders asked about this order least often first, then nearest. */
async function offerToBest(orderId, near) {
  if (!near.length) return NO_RIDER;
  const { rows: candidates } = await pool.query(
    `SELECT r.id, c.distance, r.slots_used, r.capacity
       FROM unnest($2::uuid[], $3::int[]) AS c(id, distance)
       JOIN riders r ON r.id = c.id AND r.slots_used < r.capacity
       LEFT JOIN (
         SELECT rider_id, count(*)::int AS n
           FROM rider_offers
          WHERE order_id = $1
          GROUP BY rider_id
       ) asked ON asked.rider_id = r.id
      ORDER BY coalesce(asked.n, 0), c.distance, r.id`,
    [orderId, near.map((r) => r.id), near.map((r) => r.distance)]
  );

  for (const rider of candidates) {
    const result = await sendOffer(orderId, { id: rider.id, distance: Number(rider.distance) });
    if (result) return result; // null: another transaction just filled the rider
  }
  return NO_RIDER;
}

function scheduleOfferExpiry(offerId, ttlMs) {
  const timer = setTimeout(
    () => {
      expire(offerId).catch((error) => {
        logger.error('Scheduled offer expiry failed', {
          offerId,
          errorCode: error?.code,
        });
      });
    },
    ttlMs + 25
  );
  if (typeof timer.unref === 'function') timer.unref();
}

async function sendOffer(orderId, rider) {
  const { offerTtlMs } = getConfig();
  let offerId;
  try {
    offerId = await tx(async (db) => {
      const order = await lockOrder(db, orderId);
      if (!order || order.status !== 'READY' || order.rider_id) return null;

      let inserted;
      try {
        inserted = await db.query(
          `INSERT INTO rider_offers (order_id, rider_id, distance_m, expires_at)
           VALUES ($1, $2, $3, clock_timestamp() + $4::int * interval '1 millisecond')
           ON CONFLICT DO NOTHING
           RETURNING id`,
          [orderId, rider.id, rider.distance, offerTtlMs]
        );
      } catch (error) {
        throw error;
      }
      const offer = inserted.rows[0];
      if (!offer) return null; // order already has a pending offer or finished

      const reserved = await db.query(
        'UPDATE riders SET slots_used = slots_used + 1 WHERE id = $1 AND slots_used < capacity',
        [rider.id]
      );
      if (!reserved.rowCount) throw new RiderFull();
      await addEvent(db, orderId, 'OFFER_SENT', {
        offer_id: offer.id,
        rider_id: rider.id,
      });
      return offer.id;
    });
  } catch (error) {
    if (error instanceof RiderFull) return null;
    throw error;
  }

  if (!offerId) return DONE;
  scheduleOfferExpiry(offerId, offerTtlMs);
  return { result: 'offered', riderId: rider.id };
}

/**
 * Expire an unanswered offer if its deadline (database clock) has passed.
 * Returns its order id, or null if nothing needed changing.
 */
async function closeOffer(offerId) {
  return tx(async (db) => {
    const found = await db.query('SELECT order_id FROM rider_offers WHERE id = $1', [offerId]);
    const orderId = found.rows[0]?.order_id;
    if (!orderId) return null;
    await lockOrder(db, orderId);

    const { rows } = await db.query(
      `UPDATE rider_offers
          SET status = 'expired', responded_at = clock_timestamp()
        WHERE id = $1 AND status = 'pending' AND expires_at <= clock_timestamp()
        RETURNING rider_id`,
      [offerId]
    );
    const riderId = rows[0]?.rider_id;
    if (!riderId) return null;

    await releaseSlot(db, riderId);
    await addEvent(db, orderId, 'OFFER_EXPIRED', {
      offer_id: offerId,
      rider_id: riderId,
    });
    return orderId;
  });
}

/** Expire one offer and immediately ask the next rider. */
async function expire(offerId) {
  const orderId = await closeOffer(offerId);
  if (orderId) await dispatch(orderId);
}

module.exports = {
  radiusKm,
  dispatch,
  offerToBest,
  closeOffer,
  expire,
};
