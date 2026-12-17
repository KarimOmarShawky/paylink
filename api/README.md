# PayLink API

Express 5 + TypeScript backend for PayLink (bill-payment wallet).

## Run the full stack

From the repository root (the root Compose file also starts the three
mock billers; the Compose file in this `api/` folder starts only the
API, PostgreSQL and Redis):

```bash
docker compose up --build
curl http://localhost:3000/health   # optional liveness check
```

That alone is not a working system on a fresh database: this is not yet
the brief's two-command run, because the migrations below are a manual
extra step (they are not applied automatically).

First run on a fresh database: apply the SQL migrations in
`api/src/lib/migrations/` in filename order, from the repository root (they
are not applied automatically yet; until they run, `/health` answers
but the user/payment endpoints fail because the tables do not exist):

```bash
for f in api/src/lib/migrations/*.sql; do
  docker compose exec -T db psql -U paylink -d paylink < "$f"
done
```

## Run locally without Docker

```bash
cp .env.example .env   # set DATABASE_URL and JWT_SECRET
npm install
npm run dev
```

Requires local PostgreSQL and Redis. Redis is the idempotency cache and
the Redis Streams event bus for notifications/reconciliation.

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
evidence).

Migrations `001`–`012` in `src/lib/migrations/` must all be applied
on a fresh database, including `008` refund requests, `010`
audit/reconciliation, `011` notification dedupe and `012`
reconciliation events; payment, top-up and refund transactions write
audit rows and fail without the `audit_log` table.

See the repository root `README.md` for design points and
`../docs/requirements.md` for the requirements (single copy, in docs).
