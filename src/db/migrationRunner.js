const fs = require('node:fs/promises');
const path = require('node:path');

const MIGRATIONS_DIR = path.join(__dirname, 'migrations');
const MIGRATION_FILE_PATTERN = /^(\d{3,}_[a-z0-9_]+)\.(up|down)\.sql$/;
const MIGRATION_LOCK_KEY = 728401001;

const CREATE_MIGRATIONS_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS schema_migrations (
    id TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )
`;

async function loadMigrations(migrationsDir = MIGRATIONS_DIR) {
  const entries = await fs.readdir(migrationsDir, { withFileTypes: true });
  const migrationsById = new Map();

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.sql')) {
      continue;
    }

    const match = MIGRATION_FILE_PATTERN.exec(entry.name);
    if (!match) {
      throw new Error(
        `Invalid migration filename "${entry.name}". Expected <id>.up.sql or <id>.down.sql.`
      );
    }

    const [, id, direction] = match;
    const migration = migrationsById.get(id) ?? { id, upFile: null, downFile: null };
    migration[`${direction}File`] = path.join(migrationsDir, entry.name);
    migrationsById.set(id, migration);
  }

  const migrations = [];

  for (const migration of migrationsById.values()) {
    if (!migration.upFile || !migration.downFile) {
      throw new Error(`Migration "${migration.id}" must have both .up.sql and .down.sql files.`);
    }

    const [upSql, downSql] = await Promise.all([
      fs.readFile(migration.upFile, 'utf8'),
      fs.readFile(migration.downFile, 'utf8'),
    ]);

    if (!upSql.trim() || !downSql.trim()) {
      throw new Error(`Migration "${migration.id}" must have non-empty up and down SQL.`);
    }

    migrations.push({
      id: migration.id,
      upFile: migration.upFile,
      downFile: migration.downFile,
      upSql,
      downSql,
    });
  }

  migrations.sort((left, right) => {
    if (left.id < right.id) return -1;
    if (left.id > right.id) return 1;
    return 0;
  });

  return migrations;
}

async function ensureMigrationsTable(client) {
  await client.query(CREATE_MIGRATIONS_TABLE_SQL);
}

async function acquireMigrationLock(client) {
  await client.query('SELECT pg_advisory_lock($1::bigint)', [MIGRATION_LOCK_KEY]);
}

async function releaseMigrationLock(client) {
  try {
    await client.query('SELECT pg_advisory_unlock($1::bigint)', [MIGRATION_LOCK_KEY]);
  } catch {
    // The connection may already be closed; releasing it still frees the lock.
  }
}

async function runInTransaction(client, operation) {
  await client.query('BEGIN');

  try {
    await operation();
    await client.query('COMMIT');
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Preserve the original error if the connection cannot roll back.
    }
    throw error;
  }
}

async function migrate({ pool, migrationsDir = MIGRATIONS_DIR, logger = console }) {
  const migrations = await loadMigrations(migrationsDir);
  const client = await pool.connect();
  let lockAcquired = false;

  try {
    await acquireMigrationLock(client);
    lockAcquired = true;
    await ensureMigrationsTable(client);

    const result = await client.query('SELECT id FROM schema_migrations');
    const appliedIds = new Set(result.rows.map((row) => row.id));
    const pending = migrations.filter((migration) => !appliedIds.has(migration.id));

    if (pending.length === 0) {
      logger.log('Database is up to date. No pending migrations.');
      return [];
    }

    const appliedNow = [];

    for (const migration of pending) {
      await runInTransaction(client, async () => {
        await client.query(migration.upSql);
        await client.query('INSERT INTO schema_migrations (id) VALUES ($1)', [migration.id]);
      });

      appliedNow.push(migration.id);
      logger.log(`Applied migration: ${migration.id}`);
    }

    return appliedNow;
  } finally {
    if (lockAcquired) {
      await releaseMigrationLock(client);
    }
    client.release();
  }
}

async function rollback({
  pool,
  steps = 1,
  migrationsDir = MIGRATIONS_DIR,
  logger = console,
}) {
  if (!Number.isInteger(steps) || steps < 1) {
    throw new Error('Rollback steps must be a positive integer.');
  }

  const migrations = await loadMigrations(migrationsDir);
  const migrationsById = new Map(migrations.map((migration) => [migration.id, migration]));
  const client = await pool.connect();
  let lockAcquired = false;

  try {
    await acquireMigrationLock(client);
    lockAcquired = true;
    await ensureMigrationsTable(client);

    const result = await client.query(
      'SELECT id FROM schema_migrations ORDER BY id DESC LIMIT $1',
      [steps]
    );

    if (result.rows.length === 0) {
      logger.log('No applied migrations to roll back.');
      return [];
    }

    // Validate every target before changing anything.
    for (const row of result.rows) {
      if (!migrationsById.has(row.id)) {
        throw new Error(`Applied migration "${row.id}" has no local migration files.`);
      }
    }

    const rolledBack = [];

    for (const row of result.rows) {
      const migration = migrationsById.get(row.id);

      await runInTransaction(client, async () => {
        await client.query(migration.downSql);
        await client.query('DELETE FROM schema_migrations WHERE id = $1', [migration.id]);
      });

      rolledBack.push(migration.id);
      logger.log(`Rolled back migration: ${migration.id}`);
    }

    return rolledBack;
  } finally {
    if (lockAcquired) {
      await releaseMigrationLock(client);
    }
    client.release();
  }
}

module.exports = {
  MIGRATIONS_DIR,
  loadMigrations,
  migrate,
  rollback,
};
