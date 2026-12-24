const { z } = require('zod');
const { id, normalizePoint, point } = require('../../utils/validation');

const locationBody = z.preprocess(normalizePoint, point);

const riderStatus = z.object({
  id,
  name: z.string(),
  capacity: z.number().int(),
  slots_used: z.number().int(),
  online: z.boolean(),
  last_seen: z.iso.datetime(),
});

module.exports = { locationBody, riderStatus };
