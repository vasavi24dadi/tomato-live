const { pool } = require('../../config/db');
const AppError = require('../../utils/AppError');
const { secondsLeft } = require('../orders/eta');
const { isParty } = require('../orders/transitions');
const { ONLINE_MS, riderPosition } = require('../locations/location.service');

const isOverStatus = (status) => status === 'DELIVERED' || status === 'CANCELLED';

/** Load the order snapshot and validate the watcher in one place. */
async function loadTracked(user, orderId) {
  const { rows } = await pool.query(
    `SELECT o.*, r.latitude, r.longitude, r.prep_minutes,
            (SELECT coalesce(max(id), 0) FROM order_events WHERE order_id = o.id) AS last_event
       FROM orders o
       JOIN restaurants r ON r.id = o.restaurant_id
      WHERE o.id = $1`,
    [orderId]
  );
  const row = rows[0];
  if (!row) throw new AppError('Order not found', 404, 'ORDER_NOT_FOUND');
  if (!isParty(row, user)) throw new AppError('This is not your order', 403, 'FORBIDDEN');
  return {
    id: row.id,
    status: row.status,
    rider_id: row.rider_id ?? null,
    accepted_at: row.accepted_at ?? null,
    prep_minutes: Number(row.prep_minutes),
    pickup: { lat: Number(row.latitude), lng: Number(row.longitude) },
    drop: { lat: Number(row.delivery_latitude), lng: Number(row.delivery_longitude) },
    lastEvent: String(row.last_event),
  };
}

async function historyAfter(orderId, lastEvent) {
  const { rows } = await pool.query(
    `SELECT id, type, data, created_at
       FROM order_events
      WHERE order_id = $1 AND id > $2
        AND type IN ('STATUS_CHANGED', 'RIDER_ASSIGNED')
      ORDER BY id`,
    [orderId, lastEvent]
  );
  return rows;
}

function sleep(ms, signal) {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });
}

/**
 * Stream an order's state from PostgreSQL. Changes are persisted first and
 * then read by this loop, so a client never sees an event for uncommitted data.
 */
async function track(order, out, stop, heartbeatMs, pollMs = 250) {
  let status = order.status;
  let riderId = order.rider_id;
  let acceptedAt = order.accepted_at;
  let lastEvent = order.lastEvent;
  let livePosition = null;
  let etaAt = null;
  let toldOnline = false;

  const isOnline = () =>
    livePosition !== null && livePosition.at > Date.now() - ONLINE_MS;

  const estimate = () => {
    const seconds = secondsLeft(
      {
        status,
        accepted_at: acceptedAt,
        prep_minutes: order.prep_minutes,
        pickup: order.pickup,
        drop: order.drop,
      },
      livePosition,
      Date.now()
    );
    return seconds === null ? null : Date.now() + seconds * 1000;
  };

  const tell = (type, eventId) => {
    toldOnline = isOnline();
    const event = {
      type,
      order_id: order.id,
      status,
      rider_id: riderId,
      rider_online: toldOnline,
      location: livePosition
        ? {
            lat: livePosition.lat,
            lng: livePosition.lng,
            at: new Date(livePosition.at).toISOString(),
          }
        : null,
      eta_seconds:
        etaAt === null ? null : Math.max(0, Math.round((etaAt - Date.now()) / 1000)),
      eta_at: etaAt === null ? null : new Date(etaAt).toISOString(),
    };
    out.send(event, eventId);
  };

  const loadPosition = async () => {
    livePosition = riderId ? await riderPosition(riderId) : null;
  };

  if (riderId) await loadPosition();
  etaAt = estimate();
  tell('snapshot', lastEvent);
  if (isOverStatus(status)) return;

  let nextBeat = Date.now() + heartbeatMs;
  while (!stop.aborted) {
    const wait = Math.max(1, Math.min(pollMs, nextBeat - Date.now()));
    await sleep(wait, stop);
    if (stop.aborted) return;

    const entries = await historyAfter(order.id, lastEvent);
    for (const entry of entries) {
      lastEvent = String(entry.id);
      if (entry.type === 'RIDER_ASSIGNED') {
        riderId = entry.data.rider_id;
        await loadPosition();
      } else {
        status = entry.data.to;
        if (status === 'ACCEPTED') acceptedAt = entry.created_at;
      }
      etaAt = estimate();
      tell(entry.type === 'RIDER_ASSIGNED' ? 'assigned' : 'status', String(entry.id));
      if (isOverStatus(status)) return;
    }

    if (riderId) {
      const next = await riderPosition(riderId);
      const changed =
        (next === null) !== (livePosition === null) ||
        (next &&
          livePosition &&
          (next.at !== livePosition.at ||
            next.lat !== livePosition.lat ||
            next.lng !== livePosition.lng));
      if (changed) {
        livePosition = next;
        etaAt = estimate();
        tell('location');
      }
    }

    if (Date.now() >= nextBeat) {
      nextBeat = Date.now() + heartbeatMs;
      if (toldOnline && !isOnline()) {
        // Keep the last ETA: we have no newer position to improve it with.
        tell('rider_offline');
      } else if (!riderId || isOnline()) {
        const nextEstimate = estimate();
        if (
          nextEstimate !== null &&
          etaAt !== null &&
          Math.abs(nextEstimate - etaAt) >= 60_000
        ) {
          etaAt = nextEstimate;
          tell('eta');
        }
      }
      out.heartbeat();
    }
  }
}

module.exports = { isOverStatus, loadTracked, track };
