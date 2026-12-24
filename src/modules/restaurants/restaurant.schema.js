const { z } = require('zod');
const { id, latitude, longitude } = require('../../utils/validation');
const { price } = require('../orders/order.schema');

const menuItemBody = z.object({
  name: z.string().trim().min(1).max(200),
  price,
  available: z.boolean().default(true),
});

const menuItem = z.object({
  id,
  name: z.string(),
  price: z.number().int(),
  available: z.boolean(),
});

const restaurant = z.object({
  id,
  name: z.string(),
  lat: latitude,
  lng: longitude,
  prep_minutes: z.number().int(),
});

module.exports = { menuItemBody, menuItem, restaurant };
