const { z } = require('zod');
const { id } = require('../../utils/validation');
const { orderStatus } = require('../orders/order.schema');

/** Every event has the whole current state, so an app only needs the latest one. */
const trackEvent = z.object({
  type: z.enum(['snapshot', 'status', 'assigned', 'location', 'eta', 'rider_offline']),
  order_id: id,
  status: orderStatus,
  rider_id: id.nullable(),
  rider_online: z.boolean(),
  location: z
    .object({ lat: z.number(), lng: z.number(), at: z.iso.datetime() })
    .nullable(),
  eta_seconds: z.number().int().nullable(),
  eta_at: z.iso.datetime().nullable(),
});

module.exports = { trackEvent };
