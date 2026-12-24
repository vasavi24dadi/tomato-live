-- 003_round2_workflow.up.sql
-- Forward-only alignment of the foundation schema with the Round 2 API:
--   * roles: customer, restaurant, rider, admin
--   * per-actor ids: restaurant/rider profile ids match users.id for newly created accounts
--   * uppercase order workflow, idempotency, timestamps, rider assignment
--   * menu items, order items, order event history, payment event idempotency
--   * one live dispatch offer per order and supporting indexes
-- No table is dropped and existing rows are preserved.

-- ---------------------------------------------------------------------------
-- 1. Roles and passwordless test actors
-- ---------------------------------------------------------------------------
UPDATE users
   SET role = 'restaurant'
 WHERE role = 'restaurant_owner';

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_valid;
ALTER TABLE users
  ADD CONSTRAINT users_role_valid
  CHECK (role IN ('customer', 'restaurant', 'rider', 'admin'));

-- Evaluation actors and future SSO accounts do not have a local password.
-- Login still requires a non-null email and password hash and uses bcrypt.
ALTER TABLE users ALTER COLUMN email DROP NOT NULL;
ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;

-- ---------------------------------------------------------------------------
-- 2. Restaurants: preparation estimate
-- ---------------------------------------------------------------------------
ALTER TABLE restaurants
  ADD COLUMN prep_minutes INTEGER NOT NULL DEFAULT 15;
ALTER TABLE restaurants
  ADD CONSTRAINT restaurants_prep_minutes_valid
  CHECK (prep_minutes BETWEEN 1 AND 180);

-- ---------------------------------------------------------------------------
-- 3. Riders: index for online/presence lookups
-- ---------------------------------------------------------------------------
CREATE INDEX riders_online_location_idx
  ON riders (last_location_at DESC)
  WHERE last_location_at IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 4. Menu and order line items
-- ---------------------------------------------------------------------------
CREATE TABLE menu_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id UUID NOT NULL,
  name TEXT NOT NULL,
  price INTEGER NOT NULL,
  available BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT menu_items_restaurant_id_fkey
    FOREIGN KEY (restaurant_id) REFERENCES restaurants (id) ON DELETE RESTRICT,
  CONSTRAINT menu_items_name_not_blank CHECK (btrim(name) <> ''),
  CONSTRAINT menu_items_price_range CHECK (price >= 0 AND price <= 100000)
);

CREATE INDEX menu_items_restaurant_idx ON menu_items (restaurant_id);
CREATE TRIGGER menu_items_set_updated_at
  BEFORE UPDATE ON menu_items
  FOR EACH ROW
  EXECUTE FUNCTION tomato_live_set_updated_at();

CREATE TABLE order_items (
  order_id UUID NOT NULL,
  line_no INTEGER NOT NULL,
  menu_item_id UUID,
  name TEXT NOT NULL,
  unit_price INTEGER NOT NULL,
  qty INTEGER NOT NULL,
  PRIMARY KEY (order_id, line_no),
  CONSTRAINT order_items_order_id_fkey
    FOREIGN KEY (order_id) REFERENCES orders (id) ON DELETE RESTRICT,
  CONSTRAINT order_items_menu_item_id_fkey
    FOREIGN KEY (menu_item_id) REFERENCES menu_items (id) ON DELETE RESTRICT,
  CONSTRAINT order_items_line_no_positive CHECK (line_no >= 1),
  CONSTRAINT order_items_name_not_blank CHECK (btrim(name) <> ''),
  CONSTRAINT order_items_unit_price_range CHECK (unit_price >= 0 AND unit_price <= 100000),
  CONSTRAINT order_items_qty_range CHECK (qty BETWEEN 1 AND 50)
);

CREATE INDEX order_items_menu_item_idx
  ON order_items (menu_item_id)
  WHERE menu_item_id IS NOT NULL;

-- ---------------------------------------------------------------------------
-- 5. Orders: uppercase workflow, idempotency, totals, rider and timestamps
-- ---------------------------------------------------------------------------
ALTER TABLE orders DROP CONSTRAINT IF EXISTS orders_status_valid;

UPDATE orders
   SET status = CASE status
     WHEN 'pending' THEN 'PLACED'
     WHEN 'confirmed' THEN 'ACCEPTED'
     WHEN 'preparing' THEN 'ACCEPTED'
     WHEN 'ready_for_pickup' THEN 'READY'
     WHEN 'picked_up' THEN 'PICKED_UP'
     WHEN 'delivered' THEN 'DELIVERED'
     WHEN 'cancelled' THEN 'CANCELLED'
     ELSE status
   END
 WHERE status IN ('pending', 'confirmed', 'preparing', 'ready_for_pickup', 'picked_up', 'delivered', 'cancelled');

ALTER TABLE orders ALTER COLUMN status SET DEFAULT 'PLACED';
ALTER TABLE orders
  ADD CONSTRAINT orders_status_valid
  CHECK (status IN ('PLACED', 'ACCEPTED', 'READY', 'PICKED_UP', 'DELIVERED', 'CANCELLED'));

ALTER TABLE orders ADD COLUMN total INTEGER;
UPDATE orders
   SET total = GREATEST(0, round(total_amount))::integer
 WHERE total IS NULL;
ALTER TABLE orders ALTER COLUMN total SET DEFAULT 0;
ALTER TABLE orders ALTER COLUMN total SET NOT NULL;
ALTER TABLE orders
  ADD CONSTRAINT orders_total_range CHECK (total >= 0);

ALTER TABLE orders
  ADD COLUMN rider_id UUID,
  ADD COLUMN idempotency_key TEXT,
  ADD COLUMN request_hash TEXT,
  ADD COLUMN paid_at TIMESTAMPTZ,
  ADD COLUMN accepted_at TIMESTAMPTZ,
  ADD COLUMN ready_at TIMESTAMPTZ,
  ADD COLUMN assigned_at TIMESTAMPTZ,
  ADD COLUMN picked_up_at TIMESTAMPTZ,
  ADD COLUMN promised_at TIMESTAMPTZ;

ALTER TABLE orders
  ADD CONSTRAINT orders_rider_id_fkey
    FOREIGN KEY (rider_id) REFERENCES riders (id) ON DELETE RESTRICT,
  ADD CONSTRAINT orders_customer_idempotency_key_key
    UNIQUE (customer_id, idempotency_key),
  ADD CONSTRAINT orders_idempotency_key_valid
    CHECK (idempotency_key IS NULL OR (idempotency_key <> '' AND char_length(idempotency_key) <= 255)),
  ADD CONSTRAINT orders_request_hash_valid
    CHECK (request_hash IS NULL OR (request_hash <> '' AND char_length(request_hash) <= 128));

CREATE INDEX orders_rider_created_idx
  ON orders (rider_id, created_at DESC)
  WHERE rider_id IS NOT NULL;

DROP INDEX IF EXISTS orders_active_status_idx;
CREATE INDEX orders_active_status_idx
  ON orders (status, created_at)
  WHERE status NOT IN ('DELIVERED', 'CANCELLED');

CREATE INDEX orders_ready_unassigned_idx
  ON orders (created_at)
  WHERE status = 'READY' AND rider_id IS NULL;

-- ---------------------------------------------------------------------------
-- 6. Dispatch offers: one live offer per order, distance and expiry lookup
-- ---------------------------------------------------------------------------
ALTER TABLE rider_offers
  ADD COLUMN distance_m INTEGER;
ALTER TABLE rider_offers
  ADD CONSTRAINT rider_offers_distance_non_negative
  CHECK (distance_m IS NULL OR distance_m >= 0);

CREATE UNIQUE INDEX rider_offers_one_pending_per_order_idx
  ON rider_offers (order_id)
  WHERE status = 'pending';

CREATE INDEX rider_offers_pending_expiry_idx
  ON rider_offers (expires_at)
  WHERE status = 'pending';

-- ---------------------------------------------------------------------------
-- 7. Order event history (tracking, support facts, audit)
-- ---------------------------------------------------------------------------
CREATE TABLE order_events (
  id BIGSERIAL PRIMARY KEY,
  order_id UUID NOT NULL,
  type TEXT NOT NULL,
  data JSONB NOT NULL DEFAULT '{}'::jsonb,
  actor_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT order_events_order_id_fkey
    FOREIGN KEY (order_id) REFERENCES orders (id) ON DELETE RESTRICT,
  CONSTRAINT order_events_actor_id_fkey
    FOREIGN KEY (actor_id) REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT order_events_type_not_blank CHECK (btrim(type) <> '')
);

CREATE INDEX order_events_order_idx ON order_events (order_id, id);

-- ---------------------------------------------------------------------------
-- 8. Payment webhook event idempotency
-- ---------------------------------------------------------------------------
CREATE TABLE payment_events (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  order_id UUID NOT NULL,
  amount INTEGER NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT payment_events_order_id_fkey
    FOREIGN KEY (order_id) REFERENCES orders (id) ON DELETE RESTRICT,
  CONSTRAINT payment_events_type_not_blank CHECK (btrim(type) <> ''),
  CONSTRAINT payment_events_amount_non_negative CHECK (amount >= 0)
);

CREATE INDEX payment_events_order_idx ON payment_events (order_id);
