const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };

function write(level, message, fields = {}) {
  if (process.env.NODE_ENV === 'test') return;
  const entry = {
    ts: new Date().toISOString(),
    level,
    msg: message,
    ...fields,
  };
  // Structured, line-oriented logs. Never pass headers, bodies, env objects, or
  // credentials into these fields; callers only provide safe metadata.
  const line = JSON.stringify(entry);
  if (LEVELS[level] >= LEVELS.warn) process.stderr.write(`${line}\n`);
  else process.stdout.write(`${line}\n`);
}

const logger = {
  debug: (message, fields) => write('debug', message, fields),
  info: (message, fields) => write('info', message, fields),
  warn: (message, fields) => write('warn', message, fields),
  error: (message, fields) => write('error', message, fields),
};

module.exports = logger;
