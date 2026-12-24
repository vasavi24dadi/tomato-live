-- 004_round2_dispatch_slots.down.sql
-- Reverses only the dispatch slot accounting added by 004.

DROP INDEX IF EXISTS riders_slots_open_idx;
ALTER TABLE riders DROP CONSTRAINT IF EXISTS riders_slots_used_valid;
ALTER TABLE riders DROP COLUMN IF EXISTS slots_used;
