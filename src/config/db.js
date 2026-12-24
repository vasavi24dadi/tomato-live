const path = require('node:path');
const { Pool } = require('pg');

require('dotenv').config({
  path: path.resolve(__dirname, '../../.env'),
  quiet: true,
});

const DEFAULT_POOL_OPTIONS = Object.freeze({
  ssl: false,
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 5000,
  application_name: 'tomato-live',
});

function decodeUrlPart(value, label) {
  try {
    return decodeURIComponent(value);
  } catch {
    throw new Error(`DATABASE_URL contains an invalid URL-encoded ${label}.`);
  }
}

/**
 * Parse DATABASE_URL into explicit pg connection fields.
 * Error messages intentionally never include the connection string.
 */
function parseDatabaseUrl(databaseUrl = process.env.DATABASE_URL) {
  if (!databaseUrl || typeof databaseUrl !== 'string') {
    throw new Error('DATABASE_URL is not configured. Add it to the project .env file.');
  }

  let url;
  try {
    url = new URL(databaseUrl);
  } catch {
    throw new Error('DATABASE_URL is not a valid PostgreSQL URL.');
  }

  if (!['postgres:', 'postgresql:'].includes(url.protocol)) {
    throw new Error('DATABASE_URL must use the postgres:// or postgresql:// protocol.');
  }

  const host = decodeUrlPart(url.hostname.replace(/^\[|\]$/g, ''), 'host');
  const database = decodeUrlPart(url.pathname.replace(/^\/+/, ''), 'database name');
  const user = decodeUrlPart(url.username, 'username');
  const password = decodeUrlPart(url.password, 'password');
  const port = url.port ? Number(url.port) : 5432;

  if (!host || !database || !user) {
    throw new Error('DATABASE_URL must include a host, username, and database name.');
  }

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('DATABASE_URL contains an invalid port.');
  }

  return { host, port, database, user, password };
}

function parseDatabaseSsl(value = process.env.DATABASE_SSL) {
  if (value === undefined || value === '') return false;

  const normalized = String(value).trim().toLowerCase();
  if (['true', '1', 'yes', 'on'].includes(normalized)) return true;
  if (['false', '0', 'no', 'off'].includes(normalized)) return false;

  throw new Error('DATABASE_SSL must be true or false.');
}

function createDatabasePool(databaseUrl = process.env.DATABASE_URL, ssl = parseDatabaseSsl()) {
  const connection = parseDatabaseUrl(databaseUrl);
  const pool = new Pool({
    ...connection,
    ...DEFAULT_POOL_OPTIONS,
    ssl,
  });

  pool.on('error', (error) => {
    // Never log the pool configuration or connection string.
    console.error('Unexpected PostgreSQL pool error:', error.message);
  });

  return pool;
}

const pool = createDatabasePool();

module.exports = {
  pool,
  createDatabasePool,
  parseDatabaseUrl,
  parseDatabaseSsl,
};
