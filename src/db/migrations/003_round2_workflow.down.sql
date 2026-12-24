-- 003_round2_workflow.down.sql
-- Reverses only the structures added by 003. Existing transaction guards from
-- 001/002 are left in place. Review before ever running on a populated DB.

DROP TABLE IF EXISTS payment_events;
DROP TABLE IF EXISTS order_events;
DROP TABLE IF EXISTS order_items;
DROP TABLE IF EXISTS menu_items;

DROP INDEX IF EXISTS rider_offers_pending_expiry_idx;
DROP INDEX IF EXISTS rider_offers_one_pending_per_order_idx;
ALTER TABLE rider_offers DROP CONSTRAINT IF EXISTS rider_offers_distance_non_negative;
ALTER TABLE rider_offers DROP COLUMN IF EXISTS distance_m;

DROP INDEX IF EXISTS orders_ready_unassigned_idx;
DROP INDEX IF EXISTS orders_active_status_idx;
CREATE INDEX orders_active_status_idx
  ON orders (status, created_at)
  WHERE status NOT IN ('delivered', 'cancelled');
DROP INDEX IF EXISTS orders_rider_created_idx;

ALTER TABLE orders
  DROP CONSTRAINT IF EXISTS orders_request_hash_valid,
  DROP CONSTRAINT IF EXISTS orders_idempotency_key_valid,
  DROP CONSTRAINT IF EXISTS orders_customer_idempotency_key_key,
  DROP CONSTRAINT IF EXISTS orders_rider_id_fkey,
  DROP CONSTRAINT IF EXISTS orders_total_range,
  DROP CONSTRAINT IF EXISTS orders_status_valid;

ALTER TABLE orders
  DROP COLUMN IF EXISTS promised_at,
  DROP COLUMN IF EXISTS picked_up_at,
  DROP COLUMN IF EXISTS assigned_at,
  DROP COLUMN IF EXISTS ready_at,
  DROP COLUMN IF EXISTS accepted_at,
  DROP COLUMN IF EXISTS paid_at,
  DROP COLUMN IF EXISTS request_hash,
  DROP COLUMN IF EXISTS idempotency_key,
  DROP COLUMN IF EXISTS rider_id,
  DROP COLUMN IF EXISTS total;

UPDATE orders
   SET status = CASE status
     WHEN 'PLACED' THEN 'pending'
     WHEN 'ACCEPTED' THEN 'confirmed'
     WHEN 'READY' THEN 'ready_for_pickup'
     WHEN 'PICKED_UP' THEN 'picked_up'
     WHEN 'DELIVERED' THEN 'delivered'
     WHEN 'CANCELLED' THEN 'cancelled'
     ELSE status
   END;
ALTER TABLE orders ALTER COLUMN status SET DEFAULT 'pending';
ALTER TABLE orders
  ADD CONSTRAINT orders_status_valid
  CHECK (status IN ('pending', 'confirmed', 'preparing', 'ready_for_pickup', 'picked_up', 'delivered', 'cancelled'));

DROP INDEX IF EXISTS riders_online_location_idx;

ALTER TABLE restaurants DROP CONSTRAINT IF EXISTS restaurants_prep_minutes_valid;
ALTER TABLE restaurants DROP COLUMN IF EXISTS prep_minutes;

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_valid;
UPDATE users SET role = 'restaurant_owner' WHERE role = 'restaurant';
ALTER TABLE users
  ADD CONSTRAINT users_role_valid
  CHECK (role IN ('customer', 'rider', 'restaurant_owner', 'admin'));
-- email/password_hash stay nullable; restoring NOT NULL could fail or discard
-- passwordless test accounts, so the down migration intentionally leaves them.
