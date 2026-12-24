/** Read order row and lock it until the transaction ends. */
async function lockOrder(db, id) {
  const { rows } = await db.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [id]);
  return rows[0];
}

/** Append-only order event history used by tracking, support and audits. */
async function addEvent(db, orderId, type, data = {}, actorId = null) {
  const { rows } = await db.query(
    `INSERT INTO order_events (order_id, type, data, actor_id)
     VALUES ($1, $2, $3::jsonb, $4)
     RETURNING id`,
    [orderId, type, JSON.stringify(data), actorId]
  );
  return rows[0];
}

/**
 * Free one reserved rider slot. Slots are reserved when an offer is sent and
 * released when an offer expires/is cancelled or an assigned order finishes.
 */
async function releaseSlot(db, riderId) {
  await db.query(
    'UPDATE riders SET slots_used = slots_used - 1 WHERE id = $1 AND slots_used > 0',
    [riderId]
  );
}

/** Load line items for a list of order ids, grouped by order. */
async function loadItems(db, orderIds) {
  const byOrder = new Map(orderIds.map((id) => [id, []]));
  if (!orderIds.length) return byOrder;
  const { rows } = await db.query(
    `SELECT order_id, menu_item_id, name, unit_price, qty
       FROM order_items
      WHERE order_id = ANY($1::uuid[])
      ORDER BY order_id, line_no`,
    [orderIds]
  );
  for (const row of rows) {
    byOrder.get(row.order_id)?.push({
      menu_item_id: row.menu_item_id,
      name: row.name,
      unit_price: Number(row.unit_price),
      qty: Number(row.qty),
    });
  }
  return byOrder;
}

/** API representation of a stored order. */
function toView(order, items) {
  return {
    id: order.id,
    status: order.status,
    total: Number(order.total),
    customer_id: order.customer_id,
    restaurant_id: order.restaurant_id,
    rider_id: order.rider_id ?? null,
    drop: {
      lat: Number(order.delivery_latitude),
      lng: Number(order.delivery_longitude),
    },
    items: items.map((item) => ({
      menu_item_id: item.menu_item_id ?? null,
      name: item.name,
      unit_price: Number(item.unit_price),
      qty: Number(item.qty),
    })),
    refund_due: order.status === 'CANCELLED' && order.paid_at !== null,
    promised_at: order.promised_at ?? null,
    placed_at: order.created_at,
    paid_at: order.paid_at ?? null,
    accepted_at: order.accepted_at ?? null,
    ready_at: order.ready_at ?? null,
    assigned_at: order.assigned_at ?? null,
    picked_up_at: order.picked_up_at ?? null,
    delivered_at: order.delivered_at ?? null,
    cancelled_at: order.cancelled_at ?? null,
  };
}

module.exports = { lockOrder, addEvent, releaseSlot, loadItems, toView };
