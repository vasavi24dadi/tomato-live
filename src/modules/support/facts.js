const { pool } = require('../../config/db');
const { ONLINE_MS, positionsFor } = require('../locations/location.service');
const { secondsLeft } = require('../orders/eta');
const { loadItems } = require('../orders/order.queries');
const { classifyDelay } = require('./delay');

// Everything we may tell a customer about an order, worked out by code.
// The optional AI only words these facts; it never decides them.

const why = {
  NOT_LATE: null,
  RESTAURANT_SLOW: 'The restaurant needed longer than planned.',
  NO_RIDER_AVAILABLE: 'No free rider was close enough to the restaurant.',
  OFFERS_IGNORED: 'The riders we asked did not answer in time.',
  RIDER_SLOW: 'The rider needed longer than planned.',
  RIDER_OFFLINE: 'We lost contact with the rider.',
};

function listItems(items) {
  const shown = items
    .slice(0, 3)
    .map((item) => `${item.qty} × ${item.name}`)
    .join(', ');
  return items.length > 3 ? `${shown} and ${items.length - 3} more` : shown;
}

function situation(o, silentS) {
  const lost =
    silentS * 1000 > ONLINE_MS
      ? ` The last sign of the rider was ${duration(silentS)} ago, so the estimate may be off.`
      : '';
  switch (o.status) {
    case 'PLACED':
      return 'We are waiting for the payment. After that, the restaurant starts.';
    case 'ACCEPTED':
      return 'The restaurant is preparing the food.';
    case 'READY': {
      if (o.rider_id) {
        return `The food is ready and a rider is on the way to the restaurant.${lost}`;
      }
      const asked = o.ignored
        ? ` ${o.ignored} offer${o.ignored === 1 ? '' : 's'} to riders got no answer so far.`
        : '';
      return `The food is ready and we are looking for a rider.${asked}`;
    }
    case 'PICKED_UP':
      return `The rider has picked up the food and is on the way to you.${lost}`;
    case 'DELIVERED':
      return 'The order was delivered.';
    case 'CANCELLED':
      return `The order was cancelled.${o.paid_at ? ' It was already paid, so a refund is due.' : ''}`;
    default:
      return 'The order is being processed.';
  }
}

function duration(seconds) {
  const minutes = Math.max(1, Math.round(seconds / 60));
  const [n, unit] =
    minutes < 60
      ? [minutes, 'minute']
      : minutes < 48 * 60
        ? [Math.round(minutes / 60), 'hour']
        : [Math.round(minutes / 1440), 'day'];
  return `${n} ${unit}${n === 1 ? '' : 's'}`;
}

/** `where` is always one of the fixed SQL fragments below, never user input. */
async function load(where, params) {
  const { rows } = await pool.query(
    `SELECT o.*, r.latitude AS lat, r.longitude AS lng, r.prep_minutes,
            r.name AS restaurant, f.ignored, f.ignored_s
       FROM orders o
       JOIN restaurants r ON r.id = o.restaurant_id
       CROSS JOIN LATERAL (
         SELECT count(*)::int AS ignored,
                coalesce(sum(extract(epoch FROM (expires_at - created_at))), 0)::float AS ignored_s
           FROM rider_offers
          WHERE order_id = o.id AND status = 'expired'
       ) f
      WHERE ${where}`,
    params
  );
  const now = Date.now();
  const riding = rows.filter(
    (o) => o.rider_id && (o.status === 'READY' || o.status === 'PICKED_UP')
  );
  const [items, positionMap] = await Promise.all([
    loadItems(pool, rows.map((o) => o.id)),
    positionsFor(riding.map((o) => o.rider_id)),
  ]);
  const seen = new Map();
  for (const [id, p] of positionMap) {
    seen.set(id, { at: p.at, position: { lat: p.lat, lng: p.lng } });
  }

  return rows.map((o) => {
    const rider = o.rider_id ? seen.get(o.rider_id) : undefined;
    // Never heard from them: count from when they took the order.
    const assignedMs = o.assigned_at ? new Date(o.assigned_at).getTime() : now;
    const silentS =
      !rider && !riding.includes(o)
        ? 0
        : (now - Math.max(rider?.at ?? 0, assignedMs)) / 1000;
    const journey = {
      ...o,
      prep_minutes: Number(o.prep_minutes),
      pickup: { lat: Number(o.lat), lng: Number(o.lng) },
      drop: { lat: Number(o.delivery_latitude), lng: Number(o.delivery_longitude) },
    };
    const left = secondsLeft(journey, rider?.position ?? null, now);
    const deliveredMs = o.delivered_at ? new Date(o.delivered_at).getTime() : null;
    const expectedAt = deliveredMs ?? (left === null ? null : now + left * 1000);
    const { lateS, reason } = classifyDelay(
      journey,
      {
        expectedAt,
        ignoredS: Number(o.ignored_s),
        riderSilent: silentS * 1000 > ONLINE_MS,
      },
      now
    );
    const ago = (what, at) =>
      at ? [`${what} ${duration((now - new Date(at).getTime()) / 1000)} ago`] : [];
    return {
      id: o.id,
      promised_at: o.promised_at,
      etaSeconds: left === null ? null : Math.round(left),
      lateSeconds: Math.round(lateS),
      reason,
      facts: {
        status: o.status,
        situation: situation(o, silentS),
        has_rider: o.rider_id !== null,
        food_arrives_in:
          left === null || o.status === 'PLACED' ? null : duration(left),
        late_by: reason === 'NOT_LATE' ? null : duration(lateS),
        why_late: why[reason],
        refund_due: o.status === 'CANCELLED' && o.paid_at !== null,
        restaurant: o.restaurant,
        items: listItems(items.get(o.id) ?? []),
        timeline: [
          ...ago('placed', o.created_at),
          ...ago('accepted', o.accepted_at),
          ...ago('food ready', o.ready_at),
          ...ago('rider found', o.assigned_at),
          ...ago('picked up', o.picked_up_at),
          ...ago('delivered', o.delivered_at),
          ...ago('cancelled', o.cancelled_at),
        ],
      },
    };
  });
}

/** One order of this customer. Someone else's order is simply not found. */
const customerOrder = async (customerId, orderId) =>
  (await load('o.id = $1 AND o.customer_id = $2', [orderId, customerId]))[0];

/** The order a customer most likely means: newest active, or else newest. */
const currentOrder = async (customerId) =>
  (
    await load(
      `o.id = (SELECT id FROM orders WHERE customer_id = $1
                ORDER BY status IN ('DELIVERED', 'CANCELLED'), created_at DESC
                LIMIT 1)`,
      [customerId]
    )
  )[0];

/** Ops: late or will-be-late orders, plus delivered late in the last 24h. */
async function lateOrders() {
  const orders = await load(
    `o.id IN (
       SELECT id FROM orders
        WHERE promised_at IS NOT NULL
          AND (
            status IN ('ACCEPTED', 'READY', 'PICKED_UP')
            OR (status = 'DELIVERED' AND delivered_at > promised_at
                AND delivered_at > now() - interval '24 hours')
          )
        ORDER BY status = 'DELIVERED', promised_at
        LIMIT 200
     )`,
    []
  );
  return orders
    .filter((o) => o.reason !== 'NOT_LATE')
    .sort((a, b) => b.lateSeconds - a.lateSeconds);
}

module.exports = { duration, customerOrder, currentOrder, lateOrders, situation, why };
