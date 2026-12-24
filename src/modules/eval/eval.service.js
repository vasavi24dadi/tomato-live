const crypto = require('node:crypto');
const { tx } = require('../../db/tx');
const { insertUser } = require('../auth/auth.service');
const { signToken } = require('../auth/token');

async function createEvalActors(input) {
  const seedId = crypto.randomUUID().replaceAll('-', '');
  const users = await tx(async (db) => {
    const result = { riders: [], restaurants: [], customers: [] };

    async function createActor(role, index) {
      const email = `eval-${seedId}-${role}-${index + 1}@tomato-live.invalid`;
      const user = await insertUser(db, {
        name: `Tomato Eval ${seedId} ${role} ${index + 1}`,
        email,
        password: crypto.randomBytes(32).toString('base64url'),
        role,
      });

      if (role === 'rider') {
        await db.query(
          `INSERT INTO riders
             (id, user_id, status, is_verified, current_latitude, current_longitude,
              last_location_at, capacity, slots_used)
           VALUES ($1, $1, 'available', TRUE, $2, $3, clock_timestamp(), $4, 0)`,
          [user.id, input.near.lat, input.near.lng, input.rider_capacity]
        );
      } else if (role === 'restaurant') {
        await db.query(
          `INSERT INTO restaurants
             (id, owner_user_id, name, address_line, latitude, longitude, prep_minutes, email)
           VALUES ($1, $1, $2, 'Evaluation seed location', $3, $4, 15, $5)`,
          [
            user.id,
            user.name,
            input.near.lat,
            input.near.lng,
            email,
          ]
        );
      }

      return user;
    }

    for (let index = 0; index < input.riders; index += 1) {
      result.riders.push(await createActor('rider', index));
    }
    for (let index = 0; index < input.restaurants; index += 1) {
      result.restaurants.push(await createActor('restaurant', index));
    }
    for (let index = 0; index < input.customers; index += 1) {
      result.customers.push(await createActor('customer', index));
    }

    return result;
  });

  return {
    riders: users.riders.map((user) => ({
      id: user.id,
      token: signToken(user),
      capacity: input.rider_capacity,
    })),
    restaurants: users.restaurants.map((user) => ({
      id: user.id,
      token: signToken(user),
    })),
    customers: users.customers.map((user) => ({
      id: user.id,
      token: signToken(user),
    })),
  };
}

module.exports = { createEvalActors };
