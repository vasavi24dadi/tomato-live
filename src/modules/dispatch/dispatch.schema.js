const { z } = require('zod');
const { id } = require('../../utils/validation');

const offerParams = z.object({ id, offerId: id });

const offerList = z.object({
  offers: z.array(z.object({ offer_id: id, order_id: id })),
});

module.exports = { offerParams, offerList };
