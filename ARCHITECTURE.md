# Tomato Live – System Architecture

## 1. Overview

Tomato Live is a backend system for food ordering, automated rider dispatch, and live delivery tracking.

The application uses Node.js, Express.js, and PostgreSQL. It follows a modular architecture in which each business domain has its own routes, validation, and service logic.

The Express application handles HTTP requests, while a background dispatch worker periodically checks eligible orders and creates rider offers.

## 2. High-Level Architecture

```mermaid
flowchart TD
    C[Customer / Restaurant / Rider / Admin] --> API[Express.js API]
    API --> AUTH[Authentication and Role Middleware]
    AUTH --> MODULES[Feature Modules]
    MODULES --> DB[(PostgreSQL)]
    MODULES --> PAY[Payment Webhook]
    MODULES --> SSE[SSE Tracking]
    WORKER[Dispatch Worker] --> DB
    WORKER --> RIDERS[Rider Location and Availability]
    RIDERS --> DB
    SUPPORT[Customer Support] --> DB
    SUPPORT --> AI[Optional Gemini Integration]
```

### Main components

- **Express.js API:** Receives HTTP requests and registers application routes.
- **Authentication middleware:** Verifies JWT tokens and enforces role and ownership permissions.
- **Feature modules:** Handle authentication, restaurants, orders, payments, dispatch, rider locations, tracking, and customer support.
- **PostgreSQL:** Stores application data and provides transactional consistency.
- **Dispatch worker:** Periodically searches for eligible orders and available nearby riders.
- **SSE tracking:** Streams order tracking events to authorized clients.
- **Customer support:** Uses persisted order information and an optional Gemini integration.

## 3. Request and Processing Flow

### Order creation

1. An authenticated customer selects a restaurant and menu items.
2. The API validates the request and its `Idempotency-Key`.
3. The order and its items are persisted in PostgreSQL.
4. The customer completes payment through the payment provider workflow.
5. A verified payment webhook updates the payment and order state.

### Rider dispatch

1. The restaurant marks an eligible order as `READY`.
2. The dispatch worker periodically searches for eligible orders.
3. It finds verified, recently active riders within the configured search radius.
4. The system creates a time-limited rider offer.
5. The rider can accept the offer through the acceptance endpoint.
6. Database transactions and constraints protect assignment consistency and rider capacity.

Offers expire after 30 seconds. The dispatch process can retry eligible orders when offers expire or no rider accepts.

### Live tracking

1. A rider submits location updates through the rider location endpoint.
2. The latest rider coordinates and timestamp are stored in PostgreSQL.
3. An authorized order participant connects to the order tracking SSE endpoint.
4. The server streams available tracking events over the connection.

## 4. Data Model

The main PostgreSQL entities are:

| Table | Responsibility |
|---|---|
| `users` | Customer, rider, restaurant-owner, and admin accounts |
| `restaurants` | Restaurant details, owner reference, and coordinates |
| `riders` | Rider profile, availability, location, and capacity |
| `orders` | Order details, status, delivery coordinates, and timestamps |
| `payments` | Payment records and idempotency information |
| `rider_offers` | Rider offers, expiry, and response status |
| `order_assignments` | Order-to-rider assignment history |

### Relationships

```mermaid
erDiagram
    USERS ||--o| RIDERS : has
    USERS ||--o{ RESTAURANTS : owns
    USERS ||--o{ ORDERS : places
    RESTAURANTS ||--o{ ORDERS : receives
    ORDERS ||--o{ PAYMENTS : has
    ORDERS ||--o{ RIDER_OFFERS : generates
    RIDERS ||--o{ RIDER_OFFERS : receives
    ORDERS ||--o{ ORDER_ASSIGNMENTS : has
    RIDERS ||--o{ ORDER_ASSIGNMENTS : handles
```

The schema also includes order-item data and the necessary foreign keys, unique indexes, check constraints, and timestamps.

See `docs/database-schema.md` for additional database schema details.

## 5. Reliability and Concurrency

- **Idempotency:** Prevents duplicate order creation and duplicate payment processing.
- **Transactions:** Protect multi-step database operations.
- **Unique constraints:** Prevent conflicting active assignments and duplicate pending offers.
- **Capacity management:** Rider capacity and reserved slots help prevent over-assignment.
- **Offer expiration:** Offers have a fixed expiry period and expired offers can be retried.
- **Optimistic locking:** Order and assignment versions help protect concurrent updates.
- **Graceful shutdown:** The server stops the dispatch worker and closes database connections during shutdown.

## 6. Security

- JWT-based authentication.
- Role-based and ownership-based authorization.
- Password hashing.
- Request validation.
- Payment webhook HMAC signature verification against the raw request body.
- Configurable CORS origins.
- Environment variables for secrets and database credentials.
- Centralized error handling and request logging.

## 7. Technology Choices and Trade-offs

| Choice | Reason and trade-off |
|---|---|
| Node.js and Express.js | Lightweight, modular REST API development; application-level structure must be maintained carefully. |
| PostgreSQL | Relational integrity and transactions; requires database connection and migration management. |
| Periodic dispatch worker | Simple deployment without a separate queue service; polling introduces dispatch latency. |
| Server-Sent Events | Suitable for one-way live tracking updates; clients need reconnection handling. |
| JWT authentication | Stateless API authentication; token expiry and secret management require care. |
| Optional Gemini integration | Allows AI-assisted customer support; requires an API key and external provider availability. |

Redis and BullMQ are not currently integrated. Dispatch is handled by the PostgreSQL-backed periodic worker.

## 8. Deployment and Configuration

The application is deployed as a Render Web Service with a PostgreSQL database.

- Build command: `npm ci`
- Start command: `npm start`
- Health check: `/api/health`
- Database schema: Versioned SQL migrations under `src/db/migrations/`

Production secrets and connection strings are configured through the deployment environment, not committed to Git.

## 9. Current Limitations

- Redis/BullMQ-based distributed job processing is not implemented.
- Dispatch runs as a periodic worker within the API service.
- External Gemini support requires `GEMINI_API_KEY`.
- The health endpoint checks process liveness, not full database readiness.
- Automated tests cover important application behavior, but not every possible production scenario.

