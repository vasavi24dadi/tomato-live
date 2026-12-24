-- 001_initial_schema.up.sql
-- Core Tomato Live schema: users, restaurants, riders, orders, payments,
-- rider dispatch offers, and delivery assignments.
--
-- Status columns use TEXT with CHECK constraints instead of PostgreSQL ENUM
-- types so future workflow changes can be made with normal migrations.

CREATE OR REPLACE FUNCTION tomato_live_set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- ---------------------------------------------------------------------------
-- users
-- ---------------------------------------------------------------------------
CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'customer',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT users_full_name_not_blank CHECK (btrim(full_name) <> ''),
  CONSTRAINT users_email_not_blank CHECK (btrim(email) <> ''),
  CONSTRAINT users_phone_not_blank CHECK (phone IS NULL OR btrim(phone) <> ''),
  CONSTRAINT users_password_hash_not_blank CHECK (btrim(password_hash) <> ''),
  CONSTRAINT users_role_valid CHECK (role IN ('customer', 'rider', 'restaurant_owner', 'admin'))
);

CREATE UNIQUE INDEX users_email_lower_unique_idx ON users (lower(email));
CREATE UNIQUE INDEX users_phone_unique_idx ON users (phone) WHERE phone IS NOT NULL;

-- ---------------------------------------------------------------------------
-- restaurants
-- ---------------------------------------------------------------------------
CREATE TABLE restaurants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id UUID,
  name TEXT NOT NULL,
  description TEXT,
  phone TEXT,
  email TEXT,
  address_line TEXT NOT NULL,
  latitude NUMERIC(9, 6) NOT NULL,
  longitude NUMERIC(9, 6) NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT restaurants_owner_user_id_fkey
    FOREIGN KEY (owner_user_id) REFERENCES users (id) ON DELETE SET NULL,
  CONSTRAINT restaurants_name_not_blank CHECK (btrim(name) <> ''),
  CONSTRAINT restaurants_phone_not_blank CHECK (phone IS NULL OR btrim(phone) <> ''),
  CONSTRAINT restaurants_email_not_blank CHECK (email IS NULL OR btrim(email) <> ''),
  CONSTRAINT restaurants_address_line_not_blank CHECK (btrim(address_line) <> ''),
  CONSTRAINT restaurants_latitude_range CHECK (latitude BETWEEN -90 AND 90),
  CONSTRAINT restaurants_longitude_range CHECK (longitude BETWEEN -180 AND 180)
);

CREATE INDEX restaurants_owner_user_id_idx ON restaurants (owner_user_id);
CREATE INDEX restaurants_active_name_idx ON restaurants (name) WHERE is_active;

-- ---------------------------------------------------------------------------
-- riders
-- ---------------------------------------------------------------------------
CREATE TABLE riders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  vehicle_type TEXT NOT NULL DEFAULT 'motorcycle',
  vehicle_plate TEXT,
  status TEXT NOT NULL DEFAULT 'offline',
  is_verified BOOLEAN NOT NULL DEFAULT FALSE,
  current_latitude NUMERIC(9, 6),
  current_longitude NUMERIC(9, 6),
  last_location_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT riders_user_id_key UNIQUE (user_id),
  CONSTRAINT riders_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE RESTRICT,
  CONSTRAINT riders_vehicle_type_valid
    CHECK (vehicle_type IN ('bicycle', 'scooter', 'motorcycle', 'car', 'other')),
  CONSTRAINT riders_vehicle_plate_not_blank
    CHECK (vehicle_plate IS NULL OR btrim(vehicle_plate) <> ''),
  CONSTRAINT riders_status_valid CHECK (status IN ('offline', 'available', 'busy')),
  CONSTRAINT riders_latitude_range
    CHECK (current_latitude IS NULL OR current_latitude BETWEEN -90 AND 90),
  CONSTRAINT riders_longitude_range
    CHECK (current_longitude IS NULL OR current_longitude BETWEEN -180 AND 180),
  CONSTRAINT riders_location_consistent CHECK (
    (current_latitude IS NULL AND current_longitude IS NULL AND last_location_at IS NULL)
    OR (current_latitude IS NOT NULL AND current_longitude IS NOT NULL AND last_location_at IS NOT NULL)
  )
);

-- Supports dispatch queries for verified, available riders.
CREATE INDEX riders_available_idx
  ON riders (last_location_at DESC)
  WHERE status = 'available' AND is_verified;

-- ---------------------------------------------------------------------------
-- orders
-- ---------------------------------------------------------------------------
CREATE TABLE orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_number TEXT NOT NULL,
  customer_id UUID NOT NULL,
  restaurant_id UUID NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  currency CHAR(3) NOT NULL DEFAULT 'USD',
  total_amount NUMERIC(12, 2) NOT NULL,
  delivery_address_line TEXT NOT NULL,
  delivery_latitude NUMERIC(9, 6) NOT NULL,
  delivery_longitude NUMERIC(9, 6) NOT NULL,
  delivery_notes TEXT,
  cancellation_reason TEXT,
  cancelled_at TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ,
  version INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT orders_order_number_key UNIQUE (order_number),
  CONSTRAINT orders_customer_id_fkey
    FOREIGN KEY (customer_id) REFERENCES users (id) ON DELETE RESTRICT,
  CONSTRAINT orders_restaurant_id_fkey
    FOREIGN KEY (restaurant_id) REFERENCES restaurants (id) ON DELETE RESTRICT,
  CONSTRAINT orders_order_number_not_blank CHECK (btrim(order_number) <> ''),
  CONSTRAINT orders_status_valid CHECK (
    status IN (
      'pending',
      'confirmed',
      'preparing',
      'ready_for_pickup',
      'picked_up',
      'delivered',
      'cancelled'
    )
  ),
  CONSTRAINT orders_currency_format CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT orders_total_amount_non_negative CHECK (total_amount >= 0),
  CONSTRAINT orders_delivery_address_line_not_blank CHECK (btrim(delivery_address_line) <> ''),
  CONSTRAINT orders_delivery_latitude_range CHECK (delivery_latitude BETWEEN -90 AND 90),
  CONSTRAINT orders_delivery_longitude_range CHECK (delivery_longitude BETWEEN -180 AND 180),
  CONSTRAINT orders_version_non_negative CHECK (version >= 0)
);

CREATE INDEX orders_customer_created_idx ON orders (customer_id, created_at DESC);
CREATE INDEX orders_restaurant_created_idx ON orders (restaurant_id, created_at DESC);
CREATE INDEX orders_active_status_idx
  ON orders (status, created_at)
  WHERE status NOT IN ('delivered', 'cancelled');

COMMENT ON COLUMN orders.version IS
  'Optimistic locking version. Update with version = version + 1 WHERE version = expected.';

-- ---------------------------------------------------------------------------
-- rider_offers
-- Offers are dispatched from an order to one or more riders. Accepting an
-- offer must happen in the same transaction that creates an assignment.
-- ---------------------------------------------------------------------------
CREATE TABLE rider_offers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL,
  rider_id UUID NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  expires_at TIMESTAMPTZ NOT NULL,
  responded_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT rider_offers_order_id_fkey
    FOREIGN KEY (order_id) REFERENCES orders (id) ON DELETE RESTRICT,
  CONSTRAINT rider_offers_rider_id_fkey
    FOREIGN KEY (rider_id) REFERENCES riders (id) ON DELETE RESTRICT,
  CONSTRAINT rider_offers_status_valid CHECK (
    status IN ('pending', 'accepted', 'declined', 'expired', 'cancelled')
  ),
  CONSTRAINT rider_offers_expires_after_created CHECK (expires_at > created_at),
  CONSTRAINT rider_offers_pending_has_no_response
    CHECK (status <> 'pending' OR responded_at IS NULL),
  CONSTRAINT rider_offers_responded_after_created
    CHECK (responded_at IS NULL OR responded_at >= created_at)
);

-- A rider cannot have two simultaneous pending offers for the same order.
-- Historical declined/expired/cancelled offers remain allowed.
CREATE UNIQUE INDEX rider_offers_pending_order_rider_unique_idx
  ON rider_offers (order_id, rider_id)
  WHERE status = 'pending';

CREATE INDEX rider_offers_pending_rider_idx
  ON rider_offers (rider_id, expires_at)
  WHERE status = 'pending';

CREATE INDEX rider_offers_order_status_idx ON rider_offers (order_id, status);

-- ---------------------------------------------------------------------------
-- order_assignments
-- Assignment history is append-only in normal operation. Only one active
-- assignment is allowed per order and per rider.
-- ---------------------------------------------------------------------------
CREATE TABLE order_assignments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL,
  rider_id UUID NOT NULL,
  status TEXT NOT NULL DEFAULT 'assigned',
  assigned_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  picked_up_at TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  cancellation_reason TEXT,
  version INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT order_assignments_order_id_fkey
    FOREIGN KEY (order_id) REFERENCES orders (id) ON DELETE RESTRICT,
  CONSTRAINT order_assignments_rider_id_fkey
    FOREIGN KEY (rider_id) REFERENCES riders (id) ON DELETE RESTRICT,
  CONSTRAINT order_assignments_status_valid CHECK (
    status IN ('assigned', 'picked_up', 'delivered', 'cancelled')
  ),
  CONSTRAINT order_assignments_version_non_negative CHECK (version >= 0)
);

-- Concurrency guards enforced by PostgreSQL, not only application code.
CREATE UNIQUE INDEX order_assignments_one_active_per_order_idx
  ON order_assignments (order_id)
  WHERE status IN ('assigned', 'picked_up');

CREATE UNIQUE INDEX order_assignments_one_active_per_rider_idx
  ON order_assignments (rider_id)
  WHERE status IN ('assigned', 'picked_up');

CREATE INDEX order_assignments_order_history_idx
  ON order_assignments (order_id, assigned_at DESC);

CREATE INDEX order_assignments_rider_history_idx
  ON order_assignments (rider_id, assigned_at DESC);

COMMENT ON COLUMN order_assignments.version IS
  'Optimistic locking version for assignment state transitions.';

-- ---------------------------------------------------------------------------
-- payments
-- Exactly one payment record per order. Provider and idempotency references
-- are unique to prevent duplicate charges and duplicate webhook processing.
-- ---------------------------------------------------------------------------
CREATE TABLE payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL,
  amount NUMERIC(12, 2) NOT NULL,
  currency CHAR(3) NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  provider TEXT NOT NULL,
  provider_reference TEXT,
  idempotency_key TEXT NOT NULL,
  failure_reason TEXT,
  authorized_at TIMESTAMPTZ,
  captured_at TIMESTAMPTZ,
  refunded_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT payments_order_id_key UNIQUE (order_id),
  CONSTRAINT payments_provider_reference_key UNIQUE (provider, provider_reference),
  CONSTRAINT payments_idempotency_key_key UNIQUE (idempotency_key),
  CONSTRAINT payments_order_id_fkey
    FOREIGN KEY (order_id) REFERENCES orders (id) ON DELETE RESTRICT,
  CONSTRAINT payments_amount_positive CHECK (amount > 0),
  CONSTRAINT payments_currency_format CHECK (currency ~ '^[A-Z]{3}$'),
  CONSTRAINT payments_status_valid CHECK (
    status IN (
      'pending',
      'authorized',
      'captured',
      'failed',
      'cancelled',
      'refunded',
      'partially_refunded'
    )
  ),
  CONSTRAINT payments_provider_not_blank CHECK (btrim(provider) <> ''),
  CONSTRAINT payments_provider_reference_not_blank
    CHECK (provider_reference IS NULL OR btrim(provider_reference) <> ''),
  CONSTRAINT payments_idempotency_key_not_blank CHECK (btrim(idempotency_key) <> '')
);

CREATE INDEX payments_status_updated_idx ON payments (status, updated_at);

-- ---------------------------------------------------------------------------
-- updated_at triggers
-- ---------------------------------------------------------------------------
CREATE TRIGGER users_set_updated_at
  BEFORE UPDATE ON users
  FOR EACH ROW
  EXECUTE FUNCTION tomato_live_set_updated_at();

CREATE TRIGGER restaurants_set_updated_at
  BEFORE UPDATE ON restaurants
  FOR EACH ROW
  EXECUTE FUNCTION tomato_live_set_updated_at();

CREATE TRIGGER riders_set_updated_at
  BEFORE UPDATE ON riders
  FOR EACH ROW
  EXECUTE FUNCTION tomato_live_set_updated_at();

CREATE TRIGGER orders_set_updated_at
  BEFORE UPDATE ON orders
  FOR EACH ROW
  EXECUTE FUNCTION tomato_live_set_updated_at();

CREATE TRIGGER rider_offers_set_updated_at
  BEFORE UPDATE ON rider_offers
  FOR EACH ROW
  EXECUTE FUNCTION tomato_live_set_updated_at();

CREATE TRIGGER order_assignments_set_updated_at
  BEFORE UPDATE ON order_assignments
  FOR EACH ROW
  EXECUTE FUNCTION tomato_live_set_updated_at();

CREATE TRIGGER payments_set_updated_at
  BEFORE UPDATE ON payments
  FOR EACH ROW
  EXECUTE FUNCTION tomato_live_set_updated_at();
