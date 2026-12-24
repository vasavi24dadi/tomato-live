const bcrypt = require('bcryptjs');
const { pool } = require('../../config/db');
const { tx } = require('../../db/tx');
const AppError = require('../../utils/AppError');
const { signToken } = require('./token');

const HASH_ROUNDS = 10;
const UNIQUE_VIOLATION = '23505';
const unknownUserHash = bcrypt.hashSync('no such user', HASH_ROUNDS);

async function insertUser(db, input) {
  const hash = await bcrypt.hash(input.password, HASH_ROUNDS);
  try {
    const { rows } = await db.query(
      `INSERT INTO users (full_name, email, password_hash, role)
       VALUES ($1, $2, $3, $4)
       RETURNING id, role, full_name AS name, email`,
      [input.name, input.email, hash, input.role]
    );
    return rows[0];
  } catch (error) {
    if (error && error.code === UNIQUE_VIOLATION) {
      throw new AppError('An account with this email already exists', 409, 'EMAIL_TAKEN');
    }
    throw error;
  }
}

async function register(input) {
  const user = await tx(async (db) => {
    const created = await insertUser(db, input);

    if (input.role === 'rider') {
      // The rider profile uses the same UUID as the user account (public actor id).
      await db.query(
        `INSERT INTO riders (id, user_id, status, is_verified)
         VALUES ($1, $1, 'offline', TRUE)`,
        [created.id]
      );
    }

    if (input.role === 'restaurant') {
      await db.query(
        `INSERT INTO restaurants
           (id, owner_user_id, name, address_line, latitude, longitude, prep_minutes, email)
         VALUES ($1, $1, $2, $3, $4, $5, $6, $7)`,
        [
          created.id,
          input.name,
          'Address provided at registration',
          input.lat,
          input.lng,
          input.prep_minutes,
          input.email,
        ]
      );
    }

    return created;
  });

  return { user, token: signToken(user) };
}

async function login(email, password) {
  const { rows } = await pool.query(
    `SELECT id, role, full_name AS name, email, password_hash, is_active
       FROM users
      WHERE email IS NOT NULL AND lower(email) = lower($1)
      LIMIT 1`,
    [email]
  );
  const found = rows[0];
  const hash = found?.password_hash || unknownUserHash;
  const matches = await bcrypt.compare(password, hash);
  if (!found || !found.password_hash || !found.is_active || !matches) {
    throw new AppError('Wrong email or password', 401, 'INVALID_CREDENTIALS');
  }
  const user = {
    id: found.id,
    role: found.role,
    name: found.name,
    email: found.email,
  };
  return { user, token: signToken(user) };
}

async function getUser(id) {
  const { rows } = await pool.query(
    'SELECT id, role, full_name AS name, email FROM users WHERE id = $1',
    [id]
  );
  if (!rows[0]) {
    throw new AppError('This account no longer exists', 401, 'UNAUTHENTICATED');
  }
  return rows[0];
}

async function createAdmin(input) {
  return tx(async (db) => insertUser(db, { ...input, role: 'admin' }));
}

module.exports = { register, login, getUser, createAdmin, insertUser };
