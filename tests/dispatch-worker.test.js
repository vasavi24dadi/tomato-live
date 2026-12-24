const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { startDispatchWorker } = require('../src/modules/dispatch/worker');

describe('dispatch worker lifecycle', () => {
  it('does not create duplicate sweep timers and waits for an active sweep on stop', async () => {
    let calls = 0;
    let finishSweep;
    const runSweep = () => {
      calls += 1;
      return new Promise((resolve) => {
        finishSweep = resolve;
      });
    };

    const first = startDispatchWorker({
      intervalMs: 60_000,
      runSweep,
      workerLogger: { error() {} },
    });
    const duplicate = startDispatchWorker({
      intervalMs: 60_000,
      runSweep,
      workerLogger: { error() {} },
    });

    assert.strictEqual(first, duplicate);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls, 1);

    let stopped = false;
    const stopping = first.stop().then(() => {
      stopped = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(stopped, false);

    finishSweep();
    await stopping;
    assert.equal(stopped, true);
  });
});
