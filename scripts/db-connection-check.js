let pool;

async function main() {
  ({ pool } = require('../src/config/db'));

  const result = await pool.query('SELECT 1 AS ok');

  if (result.rows[0]?.ok !== 1) {
    throw new Error('PostgreSQL returned an unexpected response.');
  }

  console.log('PostgreSQL connection successful.');
}

main()
  .catch((error) => {
    console.error('PostgreSQL connection failed:', error.message);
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
