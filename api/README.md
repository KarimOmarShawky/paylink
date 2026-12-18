# PayLink API

Express 5 + TypeScript backend for PayLink (bill-payment wallet).

## Run the full stack

The canonical two-command run is from the repository root (the root
Compose file also starts the three mock billers; the Compose file in
this `api/` folder starts only the API, PostgreSQL and Redis, without
the mock billers):

```bash
cd paylink
docker compose up --build
```

Either way, pending migrations (`001` through `012`) and the
idempotent seed run automatically before the API opens its port;
there is no manual first-run migration step. Applied migrations are
tracked with checksums in `schema_migrations`, existing manually
migrated databases are baselined, and future numbered migrations are
discovered automatically.

Optional liveness check:

```bash
curl http://localhost:3000/health
```

Compose secret defaults are for local development only; override them
outside local development.

## Run locally without Docker

```bash
cp .env.example .env   # set DATABASE_URL and JWT_SECRET
npm install
npm run dev
```

Requires local PostgreSQL and Redis. Migrations and seed still run
automatically before listening. `npm run migrate:dev` runs only that
step. Redis is the idempotency cache and the Redis Streams event bus
for notifications/reconciliation.

## Tests

```bash
npm test
npm run build
```

Postgres integration tests run only when `TEST_DATABASE_URL` is set.

## Modules

`src/modules/` on main: `user`, `wallet`, `ledger`, `payments`
(state-pattern life cycle, hold → real biller adapter call →
charge/release, Unknown re-query at 1/5/15 minutes), `fee`
(calculation/rules/promotions; the payment flow calls the calculator
and credits agent commission on completion), `biller` +
`biller_integration` (catalog, bill inquiry, TopUpNet callback,
ElectroCo/AquaCo/TopUpNet adapters), `notification` (settled-payment
SMS/push/email), `refunds` (FR-27, bill amount only, fee kept),
`fraud` (FR-19 velocity block), `audit` (FR-25 audit log) and
`reconciliation` (FR-26 one-biller settlement-file intake over Redis
Streams, comparison reports, and Unknown resolution from settlement

Migrations `001`–`012` in `src/lib/migrations/` are applied
automatically in numeric filename order on startup, followed by the
idempotent `seed.sql` defaults check. A failed migration prevents
the API from listening.

See the repository root `README.md` for design points and
`../docs/requirements.md` for the requirements (single copy, in docs).
