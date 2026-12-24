const { getConfig } = require('../../config/env');
const logger = require('../../utils/logger');
const { sweep } = require('./sweep');

let activeWorker;

function startDispatchWorker({
  intervalMs = getConfig().sweepIntervalMs,
  runSweep = sweep,
  workerLogger = logger,
} = {}) {
  if (activeWorker) return activeWorker;
  if (!Number.isInteger(intervalMs) || intervalMs < 1) {
    throw new Error('Dispatch worker interval must be a positive integer.');
  }

  let stopped = false;
  let running;
  let stopPromise;

  const tick = () => {
    if (stopped || running) return;

    let task;
    task = Promise.resolve()
      .then(runSweep)
      .catch((error) => {
        workerLogger.error('Dispatch sweep failed', {
          error: error?.message ?? 'unknown error',
        });
      })
      .finally(() => {
        if (running === task) running = undefined;
      });
    running = task;
  };

  const timer = setInterval(tick, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();

  const worker = {
    stop() {
      if (stopPromise) return stopPromise;
      stopped = true;
      clearInterval(timer);
      stopPromise = (async () => {
        if (running) await running;
        if (activeWorker === worker) activeWorker = undefined;
      })();
      return stopPromise;
    },
  };

  activeWorker = worker;
  tick();
  return worker;
}

module.exports = { startDispatchWorker };
