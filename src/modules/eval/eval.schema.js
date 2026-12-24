const { z } = require('zod');
const { point } = require('../../utils/validation');

const count = z.number().int().min(0).max(100);

const evalActorsBody = z.object({
  riders: count,
  restaurants: count,
  customers: count,
  near: point,
  rider_capacity: z.number().int().min(1).max(100),
});

module.exports = { evalActorsBody };
