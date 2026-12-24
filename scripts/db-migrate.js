let pool;

async function main() {
  ({ pool } = require('../src/config/db'));
  const { migrate } = require('../src/db/migrationRunner');

  await migrate({ pool });
}

main()
  .catch((error) => {
    console.error('Database migration failed:', error.message);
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
