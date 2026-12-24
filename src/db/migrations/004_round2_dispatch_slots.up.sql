-- 004_round2_dispatch_slots.up.sql
-- Dispatch reserves a rider slot when an offer is sent (not only when it is
-- accepted), so an offer that is ignored can never let a rider be offered
-- more work than their configured capacity. Cancelling/expiring an offer and
-- finishing or cancelling an assigned order release the slot.
--
-- Forward-only: no existing table or row is removed.

ALTER TABLE riders
  ADD COLUMN slots_used INTEGER NOT NULL DEFAULT 0;

ALTER TABLE riders
  ADD CONSTRAINT riders_slots_used_valid
  CHECK (slots_used >= 0 AND slots_used <= capacity);

COMMENT ON COLUMN riders.slots_used IS
  'Reserved capacity: undelivered assigned orders plus pending unexpired offers. Updated under row locks.';

CREATE INDEX riders_slots_open_idx
  ON riders (last_location_at DESC)
  WHERE current_latitude IS NOT NULL AND slots_used < capacity;
