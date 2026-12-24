const { Router } = require('express');
const { currentUser, requireAuth, requireRole, requireSelf } = require('../../middleware/auth');
const AppError = require('../../utils/AppError');
const { validate } = require('../../utils/validation');
const { locationBody } = require('./location.schema');
const { listRiders, savePing } = require('./location.service');

const locationRoutes = Router();

locationRoutes.post(
  '/api/riders/:id/location',
  requireAuth,
  requireRole('rider'),
  requireSelf,
  async (req, res) => {
    const { lat, lng } = validate(locationBody, req.body);
    try {
      const riderId = await savePing(currentUser(req).id, lat, lng);
      if (!riderId) {
        throw new Error('Rider record not found');
      }
    } catch {
      throw new AppError(
        'Could not save the position. Send the next one as usual',
        503,
        'LOCATION_NOT_SAVED'
      );
    }
    res.status(204).end();
  }
);

locationRoutes.get('/api/riders', requireAuth, requireRole('admin'), async (_req, res) => {
  res.json({ riders: await listRiders() });
});

module.exports = { locationRoutes };
