# PayLink API

Express 5 + TypeScript backend for PayLink (bill-payment wallet).

## Run the full stack (API + PostgreSQL + Redis)

From this `api/` folder:

```bash
docker compose up --build
curl http://localhost:3000/health   # optional liveness check
```

That alone is not a working system on a fresh database: this is not yet
the brief's two-command run, because the migrations below are a manual
extra step (they are not applied automatically).

First run on a fresh database: apply the SQL migrations in
`src/lib/migrations/` in filename order, from this `api/` folder (they
are not applied automatically yet; until they run, `/health` answers
but the user/payment endpoints fail because the tables do not exist):

```bash
for f in src/lib/migrations/*.sql; do
  docker compose exec -T db psql -U paylink -d paylink_db < "$f"
done
```

## Run locally without Docker

```bash
cp .env.example .env   # set DATABASE_URL and JWT_SECRET
npm install
npm run dev
```

Requires local PostgreSQL and Redis. Redis is the idempotency cache today;
Redis Streams is the planned event bus for notifications/reconciliation.

## Tests

```bash
npm test
npm run build
```

Postgres integration tests run only when `TEST_DATABASE_URL` is set.

## Modules

`src/modules/` on main: `user`, `wallet`, `ledger`, `payments` (including
the status-query retry command, against a simulated biller), and `fee`
(calculation endpoint/rules/promotions; the payment flow does not call the
fee calculator on main yet, so API payments currently get
`fee_amount = 0.00`).

Not on main yet, still in open pull requests: fee wiring + charge/fee
ledger split (#34), notifications (#35, migration `007`), biller
catalog/integration (#36, migration `004`), refunds (#38, migration
`008`), and agent commission crediting (#39, migration `009`, to merge
after #34). Commission is only calculated on main, never credited.

See the repository root `README.md` for design points and
`docs/requirements.md` for the requirements.
