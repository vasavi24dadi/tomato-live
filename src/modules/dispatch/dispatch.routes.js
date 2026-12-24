const { Router } = require('express');
const { currentUser, requireAuth, requireRole, requireSelf } = require('../../middleware/auth');
const { validate } = require('../../utils/validation');
const { offerParams } = require('./dispatch.schema');
const { acceptOffer, listOffers } = require('./offer.service');

const dispatchRoutes = Router();
const riderOnly = requireRole('rider');

dispatchRoutes.get(
  '/api/riders/:id/offers',
  requireAuth,
  riderOnly,
  requireSelf,
  async (req, res) => {
    res.json({ offers: await listOffers(currentUser(req).id) });
  }
);

dispatchRoutes.post(
  '/api/riders/:id/offers/:offerId/accept',
  requireAuth,
  riderOnly,
  requireSelf,
  async (req, res) => {
    const { offerId } = validate(offerParams, req.params);
    res.json(await acceptOffer(currentUser(req).id, offerId));
  }
);

module.exports = { dispatchRoutes };
