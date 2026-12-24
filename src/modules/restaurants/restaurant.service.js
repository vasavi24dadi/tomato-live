const { pool } = require('../../config/db');
const AppError = require('../../utils/AppError');

/** Active restaurants customers can browse. */
async function listRestaurants() {
  const { rows } = await pool.query(
    `SELECT id, name, latitude, longitude, prep_minutes
       FROM restaurants
      WHERE is_active
      ORDER BY name, id
      LIMIT 100`
  );
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    lat: Number(row.latitude),
    lng: Number(row.longitude),
    prep_minutes: Number(row.prep_minutes),
  }));
}

/** Available menu items for a known restaurant. */
async function listMenu(restaurantId) {
  const exists = await pool.query('SELECT 1 FROM restaurants WHERE id = $1', [restaurantId]);
  if (!exists.rowCount) {
    throw new AppError('Restaurant not found', 404, 'RESTAURANT_NOT_FOUND');
  }
  const { rows } = await pool.query(
    `SELECT id, name, price, available
       FROM menu_items
      WHERE restaurant_id = $1 AND available
      ORDER BY name, id`,
    [restaurantId]
  );
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    price: Number(row.price),
    available: row.available,
  }));
}

async function addMenuItem(restaurantId, input) {
  const exists = await pool.query('SELECT 1 FROM restaurants WHERE id = $1', [restaurantId]);
  if (!exists.rowCount) {
    throw new AppError('Restaurant not found', 404, 'RESTAURANT_NOT_FOUND');
  }
  const { rows } = await pool.query(
    `INSERT INTO menu_items (restaurant_id, name, price, available)
     VALUES ($1, $2, $3, $4)
     RETURNING id, name, price, available`,
    [restaurantId, input.name, input.price, input.available]
  );
  const row = rows[0];
  return {
    id: row.id,
    name: row.name,
    price: Number(row.price),
    available: row.available,
  };
}

module.exports = { listRestaurants, listMenu, addMenuItem };
