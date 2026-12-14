# PayLink API

Express 5 + TypeScript backend for PayLink (bill-payment wallet).

## Run the full stack (API + PostgreSQL + Redis)

```bash
docker compose up --build
curl http://localhost:3000/health
```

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

`src/modules/`: `user`, `wallet`, `ledger`, `payments` (including the
status-query retry command), and `fee`. Notifications and the biller
catalog/integration are still in open pull requests and are not on main yet.

See the repository root `README.md` for design points and
`docs/requirements.md` for the requirements.
