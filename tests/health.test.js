process.env.NODE_ENV = 'test';

const { after, before, describe, it } = require('node:test');
const assert = require('node:assert/strict');

const app = require('../src/app');
const { getConfig } = require('../src/config/env');

let server;
let baseUrl;

before(async () => {
  server = await new Promise((resolve, reject) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
    instance.once('error', reject);
  });

  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
});

describe('Tomato Live API foundation', () => {
  it('GET /api/health returns the service name and status', async () => {
    const response = await fetch(`${baseUrl}/api/health`);

    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^application\/json/);
    assert.deepEqual(await response.json(), {
      service: 'tomato-live',
      status: 'ok',
    });
  });

  it('returns a JSON 404 for unknown routes', async () => {
    const response = await fetch(`${baseUrl}/api/does-not-exist`);

    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), {
      error: {
        status: 404,
        message: 'Route not found',
        code: 'NOT_FOUND',
      },
    });
  });

  it('returns a JSON 400 for malformed JSON bodies', async () => {
    const response = await fetch(`${baseUrl}/api/health`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"invalid"',
    });

    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {
      error: {
        status: 400,
        message: 'Invalid JSON payload',
      },
    });
  });

  it('applies the configured CORS allowlist', async () => {
    const restrictedApp = app.createApp({
      ...getConfig(),
      corsOrigin: ['https://client.example'],
    });
    const restrictedServer = await new Promise((resolve, reject) => {
      const instance = restrictedApp.listen(0, '127.0.0.1', () => resolve(instance));
      instance.once('error', reject);
    });
    const url = `http://127.0.0.1:${restrictedServer.address().port}/api/health`;

    try {
      const allowed = await fetch(url, { headers: { Origin: 'https://client.example' } });
      assert.equal(allowed.headers.get('access-control-allow-origin'), 'https://client.example');

      const denied = await fetch(url, { headers: { Origin: 'https://other.example' } });
      assert.equal(denied.headers.get('access-control-allow-origin'), null);
    } finally {
      await new Promise((resolve, reject) => {
        restrictedServer.close((error) => (error ? reject(error) : resolve()));
      });
    }
  });
});
