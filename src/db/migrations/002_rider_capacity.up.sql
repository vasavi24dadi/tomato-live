-- 002_rider_capacity.up.sql
-- Allow a rider to carry multiple active assignments, up to a configured
-- capacity. The per-order partial unique index is intentionally untouched.

ALTER TABLE riders
  ADD COLUMN capacity INTEGER NOT NULL DEFAULT 1,
  ADD CONSTRAINT riders_capacity_positive CHECK (capacity > 0);

COMMENT ON COLUMN riders.capacity IS
  'Maximum concurrent active assignments (assigned or picked_up). Dispatch logic must enforce this under a row lock.';

-- Remove the old one-active-assignment-per-rider restriction.
DROP INDEX IF EXISTS order_assignments_one_active_per_rider_idx;

-- Keep a non-unique partial index so capacity checks can count a rider's
-- active assignments efficiently.
CREATE INDEX order_assignments_active_rider_idx
  ON order_assignments (rider_id)
  WHERE status IN ('assigned', 'picked_up');
