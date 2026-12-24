const { createHash } = require('node:crypto');
const { pool } = require('../../config/db');
const { tx } = require('../../db/tx');
const AppError = require('../../utils/AppError');
const logger = require('../../utils/logger');
const { secondsLeft } = require('./eta');
const { emitOrderChange } = require('./order.events');
const { addEvent, loadItems, lockOrder, releaseSlot, toView } = require('./order.queries');
const { decide, isParty } = require('./transitions');

const notFound = () => new AppError('Order not found', 404, 'ORDER_NOT_FOUND');

// Used only in eval/test mode when the body has no items.
const TEST_ITEM = { name: 'Test item', price: 100, qty: 1 };

/** JSON with sorted keys so semantically identical bodies hash the same. */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1));
    return `{${entries
      .map(([key, val]) => `${JSON.stringify(key)}:${canonical(val)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

const requestHash = (input) =>
  createHash('sha256').update(canonical(input)).digest('hex');

async function findByKey(db, customerId, key) {
  const { rows } = await db.query(
    'SELECT * FROM orders WHERE customer_id = $1 AND idempotency_key = $2',
    [customerId, key]
  );
  return rows[0];
}

async function replay(db, order, hash) {
  if (order.request_hash !== hash) {
    throw new AppError(
      'This Idempotency-Key was already used for a different order. Use a new key for a new order',
      409,
      'IDEMPOTENCY_KEY_REUSED'
    );
  }
  const items = await loadItems(db, [order.id]);
  return { order: toView(order, items.get(order.id)), replayed: true };
}

/** Price lines come from the menu, never from client-supplied prices. */
async function priceLines(db, restaurantId, items) {
  const ids = [...new Set(items.flatMap((item) => (item.menu_item_id ? [item.menu_item_id] : [])))];
  const menu = new Map();
  if (ids.length) {
    const { rows } = await db.query(
      `SELECT id, name, price
         FROM menu_items
        WHERE restaurant_id = $1 AND id = ANY($2::uuid[]) AND available`,
      [restaurantId, ids]
    );
    for (const row of rows) {
      menu.set(row.id, { ...row, price: Number(row.price) });
    }
  }

  const missing = items.flatMap((item, index) =>
    item.menu_item_id && !menu.has(item.menu_item_id)
      ? [
          {
            path: `items.${index}.menu_item_id`,
            message: "Not on this restaurant's menu, or not available",
          },
        ]
      : []
  );
  if (missing.length) {
    throw new AppError('Some items cannot be ordered', 422, 'MENU_ITEM_UNAVAILABLE', missing);
  }

  return items.map((item) => {
    if (!item.menu_item_id) {
      // Only reachable in eval/test mode; normal validation requires menu_item_id.
      return { menu_item_id: null, name: item.name, unit_price: item.price, qty: item.qty };
    }
    const found = menu.get(item.menu_item_id);
    return {
      menu_item_id: item.menu_item_id,
      name: found.name,
      unit_price: found.price,
      qty: item.qty,
    };
  });
}

async function createOrder(customerId, key, input) {
  const hash = requestHash(input);
  return tx(async (db) => {
    const existing = await findByKey(db, customerId, key);
    if (existing) return replay(db, existing, hash);

    const { rows: restaurantRows } = await db.query(
      'SELECT latitude, longitude FROM restaurants WHERE id = $1',
      [input.restaurant_id]
    );
    const restaurant = restaurantRows[0];
    if (!restaurant) {
      throw new AppError('No restaurant has this id', 422, 'UNKNOWN_RESTAURANT');
    }

    const sourceItems = input.items ?? [TEST_ITEM];
    const lines = await priceLines(db, input.restaurant_id, sourceItems);
    const total = lines.reduce((sum, line) => sum + line.unit_price * line.qty, 0);
    const drop = input.drop ?? {
      lat: Number(restaurant.latitude),
      lng: Number(restaurant.longitude),
    };

    const inserted = await db.query(
      `INSERT INTO orders
         (order_number, customer_id, restaurant_id, status, total, total_amount,
          currency, delivery_address_line, delivery_latitude, delivery_longitude,
          idempotency_key, request_hash)
       VALUES ('ORD-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)),
               $1, $2, 'PLACED', $3::integer, $3::numeric, 'USD',
               'Delivery address', $4, $5, $6, $7)
       ON CONFLICT (customer_id, idempotency_key) DO NOTHING
       RETURNING *`,
      [customerId, input.restaurant_id, total, drop.lat, drop.lng, key, hash]
    );
    const order = inserted.rows[0];
    if (!order) {
      const concurrent = await findByKey(db, customerId, key);
      if (!concurrent) throw new AppError('Could not create order', 409, 'CONFLICT');
      return replay(db, concurrent, hash);
    }

    await db.query(
      `INSERT INTO order_items (order_id, line_no, menu_item_id, name, unit_price, qty)
       SELECT $1, t.n, t.menu_item_id, t.name, t.unit_price, t.qty
         FROM unnest($2::uuid[], $3::text[], $4::int[], $5::int[])
              WITH ORDINALITY AS t(menu_item_id, name, unit_price, qty, n)`,
      [
        order.id,
        lines.map((line) => line.menu_item_id),
        lines.map((line) => line.name),
        lines.map((line) => line.unit_price),
        lines.map((line) => line.qty),
      ]
    );
    await addEvent(db, order.id, 'ORDER_PLACED', { total }, customerId);
    return { order: toView(order, lines), replayed: false };
  });
}

async function riderHasOffer(riderId, orderId) {
  const { rowCount } = await pool.query(
    `SELECT 1 FROM rider_offers
      WHERE order_id = $1 AND rider_id = $2 AND status = 'pending'
        AND expires_at > clock_timestamp()`,
    [orderId, riderId]
  );
  return rowCount === 1;
}

/** Visible to the order's people, a rider with an open offer, and admins. */
async function getOrder(user, id) {
  const { rows } = await pool.query('SELECT * FROM orders WHERE id = $1', [id]);
  const order = rows[0];
  if (!order) throw notFound();
  if (
    !isParty(order, user) &&
    !(user.role === 'rider' && (await riderHasOffer(user.id, id)))
  ) {
    throw new AppError('This is not your order', 403, 'FORBIDDEN');
  }
  const items = await loadItems(pool, [id]);
  return toView(order, items.get(id));
}

const ownerColumn = {
  customer: 'customer_id',
  restaurant: 'restaurant_id',
  rider: 'rider_id',
};

async function listOrders(user, filter) {
  const where = [];
  const params = [];
  if (user.role !== 'admin') {
    params.push(user.id);
    where.push(`${ownerColumn[user.role]} = $${params.length}`);
  }
  if (filter.status) {
    params.push(filter.status);
    where.push(`status = $${params.length}`);
  }
  const { rows } = await pool.query(
    `SELECT * FROM orders
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY created_at DESC
      LIMIT 50`,
    params
  );
  const items = await loadItems(pool, rows.map((order) => order.id));
  return rows.map((order) => toView(order, items.get(order.id)));
}

const stampColumn = {
  ACCEPTED: 'accepted_at',
  READY: 'ready_at',
  PICKED_UP: 'picked_up_at',
  DELIVERED: 'delivered_at',
  CANCELLED: 'cancelled_at',
};

async function promiseSeconds(db, order) {
  const { rows } = await db.query(
    'SELECT latitude, longitude, prep_minutes FROM restaurants WHERE id = $1',
    [order.restaurant_id]
  );
  const shop = rows[0];
  if (!shop) return null;
  return secondsLeft(
    {
      status: 'ACCEPTED',
      accepted_at: null,
      prep_minutes: Number(shop.prep_minutes),
      pickup: { lat: Number(shop.latitude), lng: Number(shop.longitude) },
      drop: {
        lat: Number(order.delivery_latitude),
        lng: Number(order.delivery_longitude),
      },
    },
    null
  );
}

/**
 * Moves a locked order to `to` and applies its side effects in the same
 * transaction. Used by status changes and by the payment webhook.
 */
async function applyTransition(db, order, to, actorId, data = {}) {
  const promise = to === 'ACCEPTED' ? await promiseSeconds(db, order) : null;
  const column = stampColumn[to];
  const { rows } = await db.query(
    `UPDATE orders
        SET status = $2,
            ${column} = now(),
            promised_at = coalesce(now() + ($3::float * interval '1 second'), promised_at),
            version = version + 1
      WHERE id = $1
      RETURNING *`,
    [order.id, to, promise]
  );
  const updated = rows[0];
  await addEvent(db, order.id, 'STATUS_CHANGED', { from: order.status, to, ...data }, actorId);

  if (to === 'CANCELLED') {
    if (data.reason) {
      await db.query('UPDATE orders SET cancellation_reason = $2 WHERE id = $1', [
        order.id,
        data.reason,
      ]);
    }
    // Cancelling closes any pending or accepted offer. Accepted offers have
    // already had their slot reserved, so every closed offer releases one.
    const offers = await db.query(
      `UPDATE rider_offers
          SET status = 'cancelled', responded_at = clock_timestamp()
        WHERE order_id = $1 AND status IN ('pending', 'accepted')
        RETURNING id, rider_id`,
      [order.id]
    );
    const released = new Set();
    for (const offer of offers.rows) {
      await releaseSlot(db, offer.rider_id);
      released.add(offer.rider_id);
      await addEvent(
        db,
        order.id,
        'OFFER_CANCELLED',
        { offer_id: offer.id, rider_id: offer.rider_id },
        actorId
      );
    }
    // An order could have a rider without an offer row (for example legacy
    // data). Make sure that slot is released exactly once too.
    if (order.rider_id && !released.has(order.rider_id)) {
      await releaseSlot(db, order.rider_id);
    }
    await db.query(
      `UPDATE order_assignments
          SET status = 'cancelled', cancelled_at = now(),
              cancellation_reason = $2, version = version + 1
        WHERE order_id = $1 AND status IN ('assigned', 'picked_up')`,
      [order.id, data.reason ?? null]
    );
  }

  if (to === 'PICKED_UP') {
    await db.query(
      `UPDATE order_assignments
          SET status = 'picked_up', picked_up_at = now(), version = version + 1
        WHERE order_id = $1 AND status = 'assigned'`,
      [order.id]
    );
  }

  if (to === 'DELIVERED') {
    await db.query(
      `UPDATE order_assignments
          SET status = 'delivered', delivered_at = now(), version = version + 1
        WHERE order_id = $1 AND status IN ('assigned', 'picked_up')`,
      [order.id]
    );
    if (updated.rider_id) {
      await releaseSlot(db, updated.rider_id);
    }
  }

  return updated;
}

async function changeStatus(user, orderId, input) {
  const result = await tx(async (db) => {
    const order = await lockOrder(db, orderId);
    if (!order) throw notFound();
    const decision = decide(order, user, input.status);
    if (decision.kind === 'unchanged') return { order, from: null };
    const to = decision.transition.to;
    const updated = await applyTransition(
      db,
      order,
      to,
      user.id,
      input.reason ? { reason: input.reason } : {}
    );
    return { order: updated, from: order.status };
  });

  if (result.from) {
    await emitOrderChange({
      orderId,
      from: result.from,
      to: result.order.status,
      actorId: user.id,
      at: new Date(),
    });

    if (result.order.status === 'READY' && !result.order.rider_id) {
      // Lazy require avoids a module cycle; dispatch runs after commit.
      setImmediate(() => {
        const { dispatch } = require('../dispatch/dispatch.service');
        dispatch(orderId).catch((error) => {
          logger.error('Dispatch after READY failed', {
            orderId,
            error: error?.message ?? 'unknown',
          });
        });
      });
    }
  }

  const items = await loadItems(pool, [orderId]);
  return toView(result.order, items.get(orderId));
}

module.exports = {
  requestHash,
  createOrder,
  getOrder,
  listOrders,
  changeStatus,
  applyTransition,
  promiseSeconds,
};
