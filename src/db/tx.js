const { pool } = require('../config/db');

/** Run `fn(client)` inside a PostgreSQL transaction; roll back on any error. */
async function tx(fn, existingPool = pool) {
  const client = await existingPool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Preserve the original error.
    }
    throw error;
  } finally {
    client.release();
  }
}

module.exports = { tx };
