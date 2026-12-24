process.env.NODE_ENV = 'test';

const { afterEach, describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { startServer, stopServer } = require('../server');

afterEach(async () => {
  await stopServer();
});

describe('HTTP server lifecycle', () => {
  it('starts one worker for concurrent startup calls and stops it during shutdown', async () => {
    let starts = 0;
    let stops = 0;
    const options = {
      port: 0,
      startWorker: () => {
        starts += 1;
        return {
          async stop() {
            stops += 1;
          },
        };
      },
    };

    const firstStart = startServer(options);
    const duplicateStart = startServer(options);
    assert.strictEqual(firstStart, duplicateStart);

    const instance = await firstStart;
    assert.equal(instance.server.listening, true);
    assert.equal(starts, 1);

    await stopServer();
    assert.equal(instance.server.listening, false);
    assert.equal(stops, 1);
  });
});
