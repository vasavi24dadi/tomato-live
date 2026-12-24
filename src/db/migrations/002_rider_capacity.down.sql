-- 002_rider_capacity.down.sql
-- Restore the original one-active-assignment-per-rider rule before removing
-- capacity. If any rider currently has multiple active assignments, CREATE
-- UNIQUE INDEX fails and the migration transaction rolls back safely.

CREATE UNIQUE INDEX order_assignments_one_active_per_rider_idx
  ON order_assignments (rider_id)
  WHERE status IN ('assigned', 'picked_up');

DROP INDEX IF EXISTS order_assignments_active_rider_idx;

ALTER TABLE riders
  DROP CONSTRAINT IF EXISTS riders_capacity_positive,
  DROP COLUMN IF EXISTS capacity;
