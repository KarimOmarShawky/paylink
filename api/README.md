# PayLink API

Express 5 + TypeScript backend for PayLink (bill-payment wallet).
This is **not** a NestJS project.

## Run the full stack (API + PostgreSQL + Redis)

```bash
docker compose up --build
curl http://localhost:3000/health
```

First run on a fresh database: apply the SQL migrations in
`src/lib/migrations/` in order (they are not applied automatically yet):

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
DATABASE_URL=postgresql://paylink:paylink@localhost:5432/paylink_db npm test
npm run build
```

Postgres integration tests run only when `TEST_DATABASE_URL` is set.

See the repository root `README.md` for modules and design points.
