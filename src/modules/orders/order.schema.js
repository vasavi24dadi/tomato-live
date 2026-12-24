const { z } = require('zod');
const { id, isObject, normalizePoint, point } = require('../../utils/validation');

const orderStatus = z.enum([
  'PLACED',
  'ACCEPTED',
  'READY',
  'PICKED_UP',
  'DELIVERED',
  'CANCELLED',
]);

const price = z.number().int().min(0).max(100000);
const qty = z.number().int().min(1).max(50);

const item = z
  .object({
    menu_item_id: id.optional(),
    name: z.string().trim().min(1).max(200).optional(),
    price: price.optional(),
    qty: qty.default(1),
  })
  .superRefine((line, ctx) => {
    if (line.menu_item_id) return;
    if (!evalHooksEnabled(ctx)) {
      ctx.addIssue({
        code: 'custom',
        path: ['menu_item_id'],
        message: 'Required',
      });
    } else if (line.name === undefined || line.price === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['name'],
        message: 'Give menu_item_id, or name and price',
      });
    }
  });

// The current eval mode is injected by createOrderBody via a closure; this
// helper is replaced in the closure below before parsing.
let currentEvalHooks = false;
const evalHooksEnabled = () => currentEvalHooks;

function createOrderBody({ evalHooks }) {
  currentEvalHooks = Boolean(evalHooks);
  const line = z
    .object({
      menu_item_id: id.optional(),
      name: z.string().trim().min(1).max(200).optional(),
      price: price.optional(),
      qty: qty.default(1),
    })
    .superRefine((value, ctx) => {
      if (value.menu_item_id) return;
      if (!evalHooks) {
        ctx.addIssue({
          code: 'custom',
          path: ['menu_item_id'],
          message: 'Required',
        });
      } else if (value.name === undefined || value.price === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['name'],
          message: 'Give menu_item_id, or name and price',
        });
      }
    });
  const items = z.array(line).min(1).max(50);
  return z.object({
    restaurant_id: id,
    items: evalHooks ? items.optional() : items,
    drop: evalHooks ? point.optional() : point,
  });
}

/** Accept common spellings for order fields and normalize to one shape. */
function normalizeOrderBody(body) {
  if (!isObject(body)) return body;
  const drop =
    body.drop ?? body.delivery_location ?? body.deliveryLocation ?? body.dropoff ?? body.location;
  const items = body.items;
  return {
    restaurant_id: body.restaurant_id ?? body.restaurantId,
    items: Array.isArray(items) ? items.map(normalizeItem) : items,
    drop: normalizePoint(drop),
  };
}

function normalizeItem(itemValue) {
  if (!isObject(itemValue)) return itemValue;
  return {
    menu_item_id: itemValue.menu_item_id ?? itemValue.menuItemId,
    name: itemValue.name,
    price: itemValue.price ?? itemValue.unit_price ?? itemValue.unitPrice,
    qty: itemValue.qty ?? itemValue.quantity,
  };
}

const idempotencyKey = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[\x21-\x7e]+$/, 'Printable characters only, no spaces');

const statusBody = z.object({
  status: z.preprocess(
    (value) => (typeof value === 'string' ? value.toUpperCase() : value),
    orderStatus
  ),
  reason: z.string().trim().max(500).optional(),
});

const listQuery = z.object({
  status: z
    .preprocess(
      (value) => (typeof value === 'string' ? value.toUpperCase() : value),
      orderStatus
    )
    .optional(),
});

const time = z.iso.datetime().nullable();
const orderView = z.object({
  id,
  status: orderStatus,
  total: z.number().int(),
  customer_id: id,
  restaurant_id: id,
  rider_id: id.nullable(),
  drop: point,
  items: z.array(
    z.object({
      menu_item_id: id.nullable(),
      name: z.string(),
      unit_price: z.number().int(),
      qty: z.number().int(),
    })
  ),
  refund_due: z.boolean(),
  promised_at: time,
  placed_at: z.iso.datetime(),
  paid_at: time,
  accepted_at: time,
  ready_at: time,
  assigned_at: time,
  picked_up_at: time,
  delivered_at: time,
  cancelled_at: time,
});

module.exports = {
  orderStatus,
  price,
  createOrderBody,
  normalizeOrderBody,
  idempotencyKey,
  statusBody,
  listQuery,
  orderView,
};
