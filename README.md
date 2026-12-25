# Tomato Live

Tomato Live is a food order dispatch and live rider tracking backend. It includes Express route modules for authentication, restaurants and menus, orders, payments, rider dispatch and location, SSE tracking, and customer support, backed by PostgreSQL.

Routes are registered by the Express app, and the periodic dispatch sweep starts with the HTTP server. Redis and BullMQ are not currently integrated. Route availability does not by itself mean that each business workflow has been verified end to end.

## Prerequisites

- Node.js 20 or newer (developed and tested on Node.js 22)
- npm 10 or newer
- PostgreSQL 13 or newer for local development (schema tested for PostgreSQL 17; `gen_random_uuid()` is built in from PostgreSQL 13)
- Redis is only needed once its integration is added in a later phase

## Installation

From the `Tomato-Live` project directory:

```bash
npm install
```

## Environment setup

Copy the example file and fill in the real values:

```powershell
# Windows PowerShell
Copy-Item .env.example .env
```

```bash
# macOS / Linux
cp .env.example .env
```

- `PORT` controls the HTTP port and defaults to `5000` when omitted.
- `DATABASE_URL` is the PostgreSQL connection URL, for example `postgresql://USER:PASSWORD@localhost:5432/tomato_live`.
- `DATABASE_SSL` defaults to `false` for local PostgreSQL. Set it to `true` when the hosted PostgreSQL endpoint requires TLS.
- `JWT_SECRET` (at least 32 characters) and `WEBHOOK_SECRET` (at least 16 characters) are required signing secrets.
- `CORS_ORIGIN` defaults to `*`; set it to a comma-separated list of allowed browser origins in production.
- `ENABLE_EVAL_HOOKS` controls the optional evaluation/test order input and should remain disabled in production.
- `GEMINI_API_KEY` is optional; without it, support answers use the persisted-data template path.
- Redis is not currently used by the application.
- Credentials and the connection URL are never logged. Never commit `.env`; it is ignored by Git.

## Run the server

```bash
# Development: restart automatically when files change
npm run dev

# Production-style start: plain Node.js
npm start
```

The API listens on `http://localhost:5000` by default. Check it with:

```bash
curl http://localhost:5000/api/health
```

```json
{
  "service": "tomato-live",
  "status": "ok"
}
```

`/api/health` is a process liveness check only; it does not query PostgreSQL. Unknown routes return a JSON `404`, malformed JSON returns a JSON `400`, and unexpected server errors return a generic `500`.

## Deploy on Render

Create a Render Web Service from the independent Tomato-Live repository root and use:

- **Build command:** `npm ci`
- **Start command:** `npm start`
- **Health check path:** `/api/health`

Set `NODE_ENV` to `production`; Render supplies `PORT`. Add `DATABASE_URL`, `DATABASE_SSL`, `JWT_SECRET`, `WEBHOOK_SECRET`, and `CORS_ORIGIN` in the service's environment settings. Prefer the Render PostgreSQL internal URL when the service and database share a region. Use `DATABASE_SSL=true` when the selected PostgreSQL endpoint requires TLS; certificate verification remains enabled. Keep `ENABLE_EVAL_HOOKS` unset or false. Never put credentials in the repository or deployment logs.

The server does not run schema migrations at startup. After configuring the production database URL, review the pending migration files and run `npm run db:migrate` once as a controlled deployment step before serving traffic. This applies pending migrations only; do not use the rollback command as part of routine deployment.

## Test the database connection

Start PostgreSQL and make sure `.env` contains a working `DATABASE_URL`, then run:

```bash
npm run db:test
```

This script executes only `SELECT 1 AS ok` through the shared pool and closes the pool afterward. It does not create tables or modify data. On success it prints:

```text
PostgreSQL connection successful.
```

On failure it prints a sanitized error message without the connection URL or password and exits with a non-zero status.

## Database migrations

SQL migrations live in `src/db/migrations/` and use paired files:

- `<id>.up.sql` applies a migration.
- `<id>.down.sql` reverses it.

Commands:

```bash
# Apply all pending migrations, each in its own transaction
npm run db:migrate

# Roll back the most recent applied migration (default: 1)
npm run db:rollback

# Roll back a specific number of migrations, newest first
npm run db:rollback -- 2

# Direct Node invocation (useful on any platform)
node scripts/db-rollback.js --steps 2
```

Migration behavior:

- Migrations are **not** run automatically by `npm start` or `npm run db:test`.
- Applied migration IDs are tracked in `schema_migrations`.
- A PostgreSQL advisory lock prevents two migration processes from running at the same time.
- Each migration and its `schema_migrations` update commit or roll back atomically.
- Rollback validates that matching local files exist before changing anything and runs each down migration in a transaction.
- Down migrations drop schema objects. Review them and take a backup before rolling back any shared or production database.

### Initial schema

| Table | Purpose |
| --- | --- |
| `users` | Customer, rider, restaurant-owner, and admin accounts. Case-insensitive unique email, optional unique phone. |
| `restaurants` | Restaurant profile, owner reference, address, coordinates, and active flag. |
| `riders` | Rider profile linked one-to-one to a user, vehicle details, availability status, last known location, and active-assignment `capacity`. |
| `orders` | Customer order, restaurant reference, status, total, currency, delivery address/coordinates, and optimistic-lock `version`. |
| `payments` | One payment record per order with amount, status, provider, provider reference, and idempotency key. |
| `rider_offers` | Dispatch offers sent to riders, with expiry, response status, and response timestamp. |
| `order_assignments` | Delivery assignment history linking an order to a rider, including concurrency guards and optimistic-lock `version`. |

Key integrity and concurrency rules:

See [`docs/database-schema.md`](docs/database-schema.md) for the column-level schema and transaction flows.

- A partial unique index allows only one active (`assigned` or `picked_up`) assignment per order.
- Migration `002_rider_capacity` removes the per-rider unique assignment index and adds `riders.capacity` (positive integer, default `1`).
- Migration `004_round2_dispatch_slots` adds `riders.slots_used` so dispatch can reserve capacity for active assignments and pending offers.
- A partial unique index prevents duplicate pending offers for the same order and rider.
- Accepting an offer should update the offer and create the assignment in one database transaction so these constraints reject competing acceptances safely.
- `payments.order_id` is unique; `idempotency_key` and `(provider, provider_reference)` are unique to prevent duplicate charges and webhook replays.
- Foreign keys use `RESTRICT` for order, payment, and assignment history. Prefer status/cancellation fields over hard deletes.
- Coordinates, amounts, currencies, statuses, and non-blank text fields are protected by `CHECK` constraints.
- `updated_at` columns are maintained by database triggers.

## Scripts

| Command | Purpose |
| --- | --- |
| `npm start` | Start the API with Node.js (`node server.js`) |
| `npm run dev` | Start with `nodemon` and reload on file changes |
| `npm test` | Run all tests with Node's built-in test runner |
| `npm run db:test` | Run the read-only PostgreSQL connectivity check |
| `npm run db:migrate` | Apply pending SQL migrations |
| `npm run db:rollback -- N` | Roll back the newest `N` applied migrations (default `1` when omitted) |
## Test accounts

For local API testing, create separate customer, restaurant, and rider accounts using `POST /api/auth/register`.

Example test roles:
- Customer: `customer`
- Restaurant: `restaurant`
- Rider: `rider`

Use `POST /api/auth/login` to obtain a bearer token for each account. Add the token to protected requests using `Authorization: Bearer <token>`.

Test accounts are created in the configured database. Use your own test email addresses and passwords; never publish real credentials, JWT tokens, or production account details in this repository.

## API

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/health` | Process liveness check; returns the service name and status. |
| `POST` | `/api/auth/register` | Register a customer, rider, or restaurant account. |
| `POST` | `/api/auth/login` | Sign in and receive a bearer token. |
| `GET` | `/api/auth/me` | Return the authenticated account. |
| `GET` | `/api/restaurants` | List active restaurants (authenticated). |
| `GET` | `/api/restaurants/:id/menu` | List available menu items (authenticated). |
| `POST` | `/api/restaurants/:id/menu` | Add a menu item (restaurant owner, own profile). |
| `POST` | `/api/orders` | Create an order (customer; requires `Idempotency-Key`). |
| `GET` | `/api/orders` | List visible orders (authenticated). |
| `GET` | `/api/orders/:id` | Read a visible order (authenticated). |
| `POST` | `/api/orders/:id/status` | Apply an allowed order status transition (authenticated). |
| `GET` | `/api/orders/:id/track` | Stream order tracking events using SSE (authenticated order party). |
| `POST` | `/api/payments/webhook` | Accept a signed payment-provider event. |
| `GET` | `/api/riders/:id/offers` | List the rider's open offers (rider, own profile). |
| `POST` | `/api/riders/:id/offers/:offerId/accept` | Accept an open offer (rider, own profile). |
| `POST` | `/api/riders/:id/location` | Update rider location (rider, own profile). |
| `GET` | `/api/riders` | List rider presence (admin). |
| `POST` | `/api/support/ask` | Ask an order-support question (customer). |
| `GET` | `/api/ops/late-orders` | List late orders and delay details (admin). |

Protected routes require `Authorization: Bearer <token>`; role and ownership requirements are enforced by route middleware. The payment webhook is unauthenticated at the HTTP layer and validates the provider signature against the raw request body.

## Project structure

```text
Tomato-Live/
├── src/
│   ├── config/                    # Database pool and validated environment
│   ├── db/                        # Transactions and versioned SQL migrations
│   ├── middleware/                # Authentication, rate limits, errors, logging
│   ├── modules/                   # Auth, orders, dispatch, tracking, and other features
│   └── app.js                     # Route registration and Express middleware
├── tests/                         # Configuration, health, routes, worker, migrations
├── scripts/
│   ├── db-connection-check.js
│   ├── db-migrate.js
│   └── db-rollback.js
├── docs/
│   └── database-schema.md         # Schema details and migration plan
├── server.js
├── .env.example
├── .gitignore
├── package.json
└── README.md
```
## Feature status

| Feature | Status |
|---|---|
| Authentication and role-based access | Implemented |
| Restaurant and menu management | Implemented |
| Idempotent order creation | Implemented |
| Payment webhook signature verification | Implemented |
| Order status management | Implemented |
| Rider location updates | Implemented |
| Automated rider dispatch and expiring offers | Implemented; live end-to-end acceptance still needs verification |
| Live order tracking using SSE | Implemented; live client connection testing pending |
| AI-powered customer support | Implemented with persisted-data fallback; external Gemini integration requires configuration |
| PostgreSQL migrations | Implemented |
| Automated test suite | 20 tests passed locally |

Feature status describes implementation and test coverage; it does not imply every production workflow has been independently verified.

```
## AI usage log

AI assistance was used during development for:
- Discussing backend architecture and implementation approaches.
- Reviewing code structure and troubleshooting development and deployment errors.
- Improving API validation, error handling, and test coverage.
- Reviewing README content and technical documentation.

All suggested changes were reviewed and tested during development. The developer remains responsible for the implementation, understanding the code, and verifying the application behavior.
## Current scope

- The Express app is separated from the server bootstrap; rejected async route promises go to the centralized error handler.
- The payment webhook is mounted before JSON parsing so it can validate the original request bytes.
- The server starts one periodic PostgreSQL-backed dispatch sweep and stops it gracefully during shutdown. Tests that import the app do not start a worker.
- Redis and BullMQ are not integrated. Existing automated tests verify route registration, access guards, raw webhook body handling, and worker lifecycle; they do not prove all business workflows end to end.
