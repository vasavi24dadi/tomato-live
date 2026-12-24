const { pool } = require('../../config/db');
const { nearby } = require('../locations/location.service');
const { closeOffer, dispatch, offerToBest, radiusKm } = require('./dispatch.service');

// PostgreSQL-backed safety net: closes overdue offers, repairs missed
// dispatch jobs, retries waiting orders, and records long waits for ops.

async function sweep({ longWaits = false } = {}) {
  await closeOverdueOffers();
  if (longWaits) await reportLongWaits();
  await retryWaitingOrders();
}

async function closeOverdueOffers() {
  const { rows } = await pool.query(
    `SELECT id
       FROM rider_offers
      WHERE status = 'pending' AND expires_at <= clock_timestamp()
      ORDER BY expires_at
      LIMIT 200`
  );
  for (const offer of rows) {
    await closeOffer(offer.id);
  }
}

async function reportLongWaits() {
  await pool.query(
    `INSERT INTO order_events (order_id, type)
     SELECT o.id, 'NO_RIDER_AVAILABLE'
       FROM orders o
      WHERE o.status = 'READY'
        AND o.rider_id IS NULL
        AND coalesce(o.ready_at, o.created_at) < now() - interval '15 minutes'
        AND NOT EXISTS (
          SELECT 1 FROM order_events e
           WHERE e.order_id = o.id AND e.type = 'NO_RIDER_AVAILABLE'
        )`
  );
}

async function retryWaitingOrders() {
  const { rows: waiting } = await pool.query(
    `SELECT o.id, r.latitude, r.longitude,
            extract(epoch FROM now() - coalesce(o.ready_at, o.created_at))::float AS waited
       FROM orders o
       JOIN restaurants r ON r.id = o.restaurant_id
      WHERE o.status = 'READY'
        AND o.rider_id IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM rider_offers f
           WHERE f.order_id = o.id AND f.status = 'pending'
        )
      ORDER BY coalesce(o.ready_at, o.created_at) ASC
      LIMIT 1000`
  );
  if (!waiting.length) return;

  const searches = new Map();
  for (const order of waiting) {
    const km = radiusKm(order.waited);
    const lat = Number(order.latitude);
    const lng = Number(order.longitude);
    const place = `${lat},${lng},${km}`;
    if (!searches.has(place)) {
      searches.set(place, await nearby(lat, lng, km));
    }
    const near = searches.get(place);
    if (!near.length) continue;
    const result = await offerToBest(order.id, near);
    if (result.result === 'offered') {
      // No shared mutable hint is needed: offerToBest re-reads slot usage
      // from PostgreSQL under locks for every order.
    }
  }
}

module.exports = { sweep, closeOverdueOffers, retryWaitingOrders, reportLongWaits };
