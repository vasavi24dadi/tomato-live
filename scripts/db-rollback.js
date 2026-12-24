let pool;

function parseSteps(args) {
  if (args.length === 0) {
    return 1;
  }

  let rawValue;

  if (args.length === 1 && /^--steps=\d+$/.test(args[0])) {
    rawValue = args[0].slice('--steps='.length);
  } else if (args.length === 1 && /^\d+$/.test(args[0])) {
    // npm can consume a long flag and forward only its value.
    rawValue = args[0];
  } else if (args.length === 2 && args[0] === '--steps' && /^\d+$/.test(args[1])) {
    rawValue = args[1];
  }

  if (rawValue !== undefined) {
    const steps = Number.parseInt(rawValue, 10);

    if (Number.isSafeInteger(steps) && steps > 0) {
      return steps;
    }
  }

  throw new Error('Usage: npm run db:rollback -- <positive integer>');
}

async function main() {
  const steps = parseSteps(process.argv.slice(2));

  ({ pool } = require('../src/config/db'));
  const { rollback } = require('../src/db/migrationRunner');

  await rollback({ pool, steps });
}

main()
  .catch((error) => {
    console.error('Database rollback failed:', error.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (!pool) {
      return;
    }

    try {
      await pool.end();
    } catch {
      // Ignore shutdown errors so the original failure is preserved.
    }
  });
