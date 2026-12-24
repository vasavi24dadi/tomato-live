process.env.DATABASE_URL =
  'postgresql://test_user:test_password@localhost:5432/tomato_live?sslmode=require';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const {
  createDatabasePool,
  parseDatabaseSsl,
  parseDatabaseUrl,
} = require('../src/config/db');

describe('PostgreSQL configuration', () => {
  it('parses DATABASE_URL into explicit connection fields', () => {
    const config = parseDatabaseUrl(
      'postgresql://app_user:p%40ssword@localhost:5432/tomato_live?sslmode=require'
    );

    assert.deepEqual(config, {
      host: 'localhost',
      port: 5432,
      database: 'tomato_live',
      user: 'app_user',
      password: 'p@ssword',
    });
  });

  it('disables SSL by default and applies safe pool defaults', async () => {
    const pool = createDatabasePool(
      'postgresql://app_user:secret@localhost:5432/tomato_live?sslmode=require'
    );

    try {
      assert.equal(pool.options.ssl, false);
      assert.equal(pool.options.max, 10);
      assert.equal(pool.options.connectionTimeoutMillis, 5000);
      assert.equal(pool.options.application_name, 'tomato-live');
    } finally {
      await pool.end();
    }
  });

  it('enables TLS for hosted PostgreSQL when configured', async () => {
    assert.equal(parseDatabaseSsl('true'), true);
    assert.equal(parseDatabaseSsl('false'), false);
    assert.throws(() => parseDatabaseSsl('maybe'), /DATABASE_SSL must be true or false/);

    const pool = createDatabasePool(
      'postgresql://app_user:secret@localhost:5432/tomato_live',
      parseDatabaseSsl('true')
    );
    try {
      assert.equal(pool.options.ssl, true);
    } finally {
      await pool.end();
    }
  });

  it('rejects missing or malformed database configuration without echoing secrets', () => {
    assert.throws(
      () => parseDatabaseUrl(''),
      (error) =>
        error.message === 'DATABASE_URL is not configured. Add it to the project .env file.'
    );

    assert.throws(
      () => parseDatabaseUrl('mysql://user:top-secret@localhost/tomato_live'),
      (error) =>
        error.message === 'DATABASE_URL must use the postgres:// or postgresql:// protocol.' &&
        !error.message.includes('top-secret')
    );

    assert.throws(
      () => parseDatabaseUrl('not-a-url-with-top-secret'),
      (error) =>
        error.message === 'DATABASE_URL is not a valid PostgreSQL URL.' &&
        !error.message.includes('top-secret')
    );
  });
});
