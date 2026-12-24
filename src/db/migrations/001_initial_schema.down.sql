-- 001_initial_schema.down.sql
-- Reverse order of dependencies. No CASCADE is used so unexpected dependents
-- cause a safe failure instead of being dropped silently.

DROP TABLE IF EXISTS payments;
DROP TABLE IF EXISTS order_assignments;
DROP TABLE IF EXISTS rider_offers;
DROP TABLE IF EXISTS orders;
DROP TABLE IF EXISTS riders;
DROP TABLE IF EXISTS restaurants;
DROP TABLE IF EXISTS users;

DROP FUNCTION IF EXISTS tomato_live_set_updated_at();
