process.env.NODE_ENV = 'test';

const { after, before, describe, it } = require('node:test');
const assert = require('node:assert/strict');

const app = require('../src/app');
const { getConfig } = require('../src/config/env');
const { sign } = require('../src/modules/payments/signature');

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

async function request(method, path, body) {
  const headers = {};
  const options = { method, headers };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    options.body = typeof body === 'string' ? body : JSON.stringify(body);
  }
  return fetch(`${baseUrl}${path}`, options);
}

describe('registered API routes', () => {
  it('registers every declared endpoint and rejects unauthenticated protected requests', async () => {
    const cases = [
      ['POST', '/api/auth/register', {}, 400],
      ['POST', '/api/auth/login', {}, 400],
      ['GET', '/api/auth/me', undefined, 401],
      ['POST', '/api/orders', {}, 401],
      ['GET', '/api/orders', undefined, 401],
      ['GET', '/api/orders/not-a-uuid', undefined, 401],
      ['POST', '/api/orders/not-a-uuid/status', {}, 401],
      ['GET', '/api/restaurants', undefined, 401],
      ['GET', '/api/restaurants/not-a-uuid/menu', undefined, 401],
      ['POST', '/api/restaurants/not-a-uuid/menu', {}, 401],
      ['GET', '/api/riders/not-a-uuid/offers', undefined, 401],
      ['POST', '/api/riders/not-a-uuid/offers/not-a-uuid/accept', {}, 401],
      ['POST', '/api/riders/not-a-uuid/location', {}, 401],
      ['GET', '/api/riders', undefined, 401],
      ['GET', '/api/orders/not-a-uuid/track', undefined, 401],
      ['POST', '/api/payments/webhook', '{}', 401],
      ['POST', '/api/support/ask', {}, 401],
      ['GET', '/api/ops/late-orders', undefined, 401],
    ];

    for (const [method, path, body, expectedStatus] of cases) {
      const response = await request(method, path, body);
      assert.equal(response.status, expectedStatus, `${method} ${path}`);
      if (expectedStatus === 401) {
        assert.equal(response.headers.get('www-authenticate'), 'Bearer', `${method} ${path}`);
      }
    }
  });

  it('verifies a payment webhook signature over the exact raw request body', async () => {
    const rawBody = Buffer.from('{\n  "id": "test-event", "type": "test.ignored"\n}');
    const response = await fetch(`${baseUrl}/api/payments/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Signature': sign(getConfig().webhookSecret, rawBody),
      },
      body: rawBody,
    });

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { received: true, result: 'ignored' });
  });
});
