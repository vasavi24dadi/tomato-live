const { Router } = require('express');
const { requireAuth, requireRole, requireSelf } = require('../../middleware/auth');
const { idParams, validate } = require('../../utils/validation');
const { menuItemBody } = require('./restaurant.schema');
const { addMenuItem, listMenu, listRestaurants } = require('./restaurant.service');

const restaurantRoutes = Router();

restaurantRoutes.get('/api/restaurants', requireAuth, async (_req, res) => {
  res.json({ restaurants: await listRestaurants() });
});

restaurantRoutes.get('/api/restaurants/:id/menu', requireAuth, async (req, res) => {
  const { id } = validate(idParams, req.params);
  res.json({ items: await listMenu(id) });
});

restaurantRoutes.post(
  '/api/restaurants/:id/menu',
  requireAuth,
  requireRole('restaurant'),
  requireSelf,
  async (req, res) => {
    const { id } = validate(idParams, req.params);
    res.status(201).json(await addMenuItem(id, validate(menuItemBody, req.body)));
  }
);

module.exports = { restaurantRoutes };
