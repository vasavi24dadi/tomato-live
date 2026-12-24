process.env.NODE_ENV = 'test';

const { after, describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { loadConfig } = require('../src/config/env');
const appModule = require('../src/app');

function listen(app) {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', () => resolve(server));
    server.once('error', reject);
  });
}

function post(baseUrl, body) {
  return fetch(`${baseUrl}/api/eval/actors`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

const validBody = {
  riders: 1,
  restaurants: 1,
  customers: 1,
  near: { lat: 12.97, lng: 77.59 },
  rider_capacity: 2,
};

describe('evaluation actor endpoint gating and validation', () => {
  let disabledServer;
  let enabledServer;

  after(async () => {
    for (const server of [disabledServer, enabledServer]) {
      if (server) await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  });

  it('is absent unless ENABLE_EVAL_HOOKS is explicitly enabled', async () => {
    const disabledConfig = loadConfig({
      ...process.env,
      NODE_ENV: 'test',
      ENABLE_EVAL_HOOKS: 'false',
      EVAL_HOOKS_ENABLED: 'true',
    });
    assert.equal(disabledConfig.evalActorsEnabled, false);

    disabledServer = await listen(appModule.createApp(disabledConfig));
    const response = await post(
      `http://127.0.0.1:${disabledServer.address().port}`,
      validBody
    );
    assert.equal(response.status, 404);
  });

  it('validates counts, capacity, and coordinates before creating actors', async () => {
    const enabledConfig = loadConfig({
      ...process.env,
      NODE_ENV: 'test',
      ENABLE_EVAL_HOOKS: 'true',
      EVAL_HOOKS_ENABLED: 'false',
    });
    assert.equal(enabledConfig.evalActorsEnabled, true);

    enabledServer = await listen(appModule.createApp(enabledConfig));
    const baseUrl = `http://127.0.0.1:${enabledServer.address().port}`;
    const invalidCases = [
      { ...validBody, riders: -1 },
      { ...validBody, customers: 1.5 },
      { ...validBody, rider_capacity: 0 },
      { ...validBody, near: { lat: 91, lng: 77.59 } },
      { ...validBody, near: { lat: 12.97, lng: 181 } },
    ];

    for (const body of invalidCases) {
      const response = await post(baseUrl, body);
      assert.equal(response.status, 400);
      assert.equal((await response.json()).error.code, 'VALIDATION_ERROR');
    }
  });
});
