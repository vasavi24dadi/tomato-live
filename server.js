require('dotenv').config({ quiet: true });

const logger = require('./src/utils/logger');
const { loadConfig } = require('./src/config/env');
const { startDispatchWorker } = require('./src/modules/dispatch/worker');

let startup;

function startServer(options = {}) {
  if (startup) return startup;

  const config = options.config ?? loadConfig();
  const app = options.app ?? require('./src/app');
  const startWorker = options.startWorker ?? startDispatchWorker;

  startup = new Promise((resolve, reject) => {
    const server = app.listen(options.port ?? config.port);
    let listening = false;

    const onError = (error) => {
      if (!listening) {
        startup = undefined;
        reject(error);
        return;
      }
      logger.error('HTTP server error', { error: error.message });
    };

    server.on('error', onError);
    server.once('listening', () => {
      listening = true;

      let worker;
      try {
        worker = startWorker({ intervalMs: config.sweepIntervalMs });
        if (!worker || typeof worker.stop !== 'function') {
          throw new Error('Dispatch worker must provide a stop() method.');
        }
      } catch (error) {
        server.close(() => {});
        startup = undefined;
        reject(error);
        return;
      }

      let closePromise;
      const instance = {
        server,
        stop() {
          if (closePromise) return closePromise;
          closePromise = (async () => {
            try {
              const results = await Promise.allSettled([
                Promise.resolve().then(() => worker.stop()),
                new Promise((resolveClose, rejectClose) => {
                  server.close((error) => (error ? rejectClose(error) : resolveClose()));
                }),
              ]);
              const failure = results.find((result) => result.status === 'rejected');
              if (failure) throw failure.reason;
            } finally {
              if (startup === instancePromise) startup = undefined;
            }
          })();
          return closePromise;
        },
      };
      const instancePromise = startup;
      resolve(instance);
    });
  });

  return startup;
}

async function stopServer() {
  if (!startup) return;
  const instance = await startup;
  return instance.stop();
}

async function main() {
  try {
    const { server } = await startServer();
    logger.info('Tomato Live API listening', {
      port: server.address().port,
      nodeEnv: loadConfig().nodeEnv,
    });
  } catch (error) {
    logger.error('Failed to start Tomato Live API', { error: error.message });
    process.exitCode = 1;
    return;
  }

  const shutdown = async (signal) => {
    let shutdownError;
    try {
      await stopServer();
    } catch (error) {
      shutdownError = error;
    }

    try {
      const { pool } = require('./src/config/db');
      await pool.end();
    } catch (error) {
      if (!shutdownError) shutdownError = error;
    }

    if (shutdownError) {
      logger.error('Graceful shutdown failed', { error: shutdownError.message });
      process.exitCode = 1;
      return;
    }

    process.exitCode = signal === 'SIGINT' ? 130 : 143;
  };

  process.once('SIGINT', () => shutdown('SIGINT'));
  process.once('SIGTERM', () => shutdown('SIGTERM'));
}

if (require.main === module) {
  main();
}

module.exports = { startServer, stopServer };
