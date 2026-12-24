const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const { loadMigrations } = require('../src/db/migrationRunner');

const REQUIRED_TABLES = [
  'order_assignments',
  'orders',
  'payments',
  'restaurants',
  'rider_offers',
  'riders',
  'users',
];

describe('SQL migrations', () => {
  it('loads paired, non-empty up and down migrations in ascending order', async () => {
    const migrations = await loadMigrations();

    assert.ok(migrations.length >= 1);
    assert.equal(migrations[0].id, '001_initial_schema');

    const ids = migrations.map((migration) => migration.id);
    assert.deepEqual(ids, [...ids].sort());

    for (const migration of migrations) {
      assert.ok(migration.upSql.trim().length > 0);
      assert.ok(migration.downSql.trim().length > 0);
    }
  });

  it('creates the required tables and drops exactly those tables on rollback', async () => {
    const migrations = await loadMigrations();
    const initial = migrations.find((migration) => migration.id === '001_initial_schema');

    assert.ok(initial);

    const createdTables = [
      ...initial.upSql.matchAll(/CREATE TABLE\s+([a-z_][a-z0-9_]*)/gi),
    ]
      .map((match) => match[1].toLowerCase())
      .sort();

    const droppedTables = [
      ...initial.downSql.matchAll(/DROP TABLE IF EXISTS\s+([a-z_][a-z0-9_]*)/gi),
    ]
      .map((match) => match[1].toLowerCase())
      .sort();

    assert.deepEqual(createdTables, REQUIRED_TABLES);
    assert.deepEqual(droppedTables, REQUIRED_TABLES);
    assert.match(initial.downSql, /DROP FUNCTION IF EXISTS tomato_live_set_updated_at\(\);/);
  });

  it('includes database-enforced concurrency and uniqueness guards', async () => {
    const [initial] = await loadMigrations();

    assert.match(initial.upSql, /CREATE UNIQUE INDEX order_assignments_one_active_per_order_idx/);
    assert.match(initial.upSql, /CREATE UNIQUE INDEX order_assignments_one_active_per_rider_idx/);
    assert.match(initial.upSql, /CREATE UNIQUE INDEX rider_offers_pending_order_rider_unique_idx/);
    assert.match(initial.upSql, /CREATE UNIQUE INDEX users_email_lower_unique_idx/);
    assert.match(initial.upSql, /CONSTRAINT payments_idempotency_key_key UNIQUE \(idempotency_key\)/);
    assert.match(initial.upSql, /CONSTRAINT payments_provider_reference_key UNIQUE/);
  });

  it('adds rider capacity and removes only the rider-level active-assignment limit', async () => {
    const migrations = await loadMigrations();
    const capacity = migrations.find((migration) => migration.id === '002_rider_capacity');

    assert.ok(capacity);
    assert.equal(migrations[1].id, '002_rider_capacity');
    assert.match(
      capacity.upSql,
      /ADD COLUMN\s+capacity\s+INTEGER\s+NOT NULL\s+DEFAULT\s+1/i
    );
    assert.match(
      capacity.upSql,
      /ADD CONSTRAINT\s+riders_capacity_positive\s+CHECK\s*\(\s*capacity\s*>\s*0\s*\)/i
    );
    assert.match(
      capacity.upSql,
      /DROP INDEX IF EXISTS\s+order_assignments_one_active_per_rider_idx/i
    );
    assert.match(
      capacity.upSql,
      /CREATE INDEX\s+order_assignments_active_rider_idx[\s\S]*WHERE status IN \('assigned', 'picked_up'\)/i
    );
    assert.doesNotMatch(capacity.upSql, /order_assignments_one_active_per_order_idx/i);
    assert.doesNotMatch(capacity.upSql, /DROP TABLE/i);
    assert.doesNotMatch(capacity.upSql, /DROP COLUMN\s+(?!capacity\b)/i);
  });

  it('rolls back rider capacity and restores the rider-level unique guard', async () => {
    const migrations = await loadMigrations();
    const capacity = migrations.find((migration) => migration.id === '002_rider_capacity');

    assert.ok(capacity);
    assert.match(
      capacity.downSql,
      /CREATE UNIQUE INDEX\s+order_assignments_one_active_per_rider_idx[\s\S]*WHERE status IN \('assigned', 'picked_up'\)/i
    );
    assert.match(
      capacity.downSql,
      /DROP INDEX IF EXISTS\s+order_assignments_active_rider_idx/i
    );
    assert.match(
      capacity.downSql,
      /DROP CONSTRAINT IF EXISTS\s+riders_capacity_positive/i
    );
    assert.match(capacity.downSql, /DROP COLUMN IF EXISTS\s+capacity/i);
    assert.doesNotMatch(capacity.downSql, /order_assignments_one_active_per_order_idx/i);
    assert.doesNotMatch(capacity.downSql, /DROP TABLE/i);
    assert.doesNotMatch(capacity.downSql, /CASCADE/i);
  });
});
