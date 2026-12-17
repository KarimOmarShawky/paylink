# PayLink Deployment Guide

## Prerequisites

- Docker Desktop with Docker Compose
- Git
- Node.js 24 and npm (only for running tests or the API without Docker)

## Start the full stack

Run Compose from the **repository root**, not from `api/`. The root
`docker-compose.yml` is the full stack required by the brief: the API,
PostgreSQL 16, Redis 7 (idempotency cache and Redis Streams event bus),
and the three mock billers (ElectroCo, AquaCo and TopUpNet).
`api/docker-compose.yml` starts only the API, PostgreSQL and Redis, so
payments cannot reach the mock billers from that stack.

```bash
docker compose up --build
```

The API listens on <http://localhost:3000>. It waits for PostgreSQL and
Redis health checks; the mock billers are started but not health-gated,
so a biller outage does not stop the API or payments to other billers.

## Database migrations

On the current `main`, migrations are **not** applied automatically.
On a fresh database, apply the SQL files in `api/src/lib/migrations/`
once, in filename order (`001` through `012`, including
`011_notification_dedupe_index.sql` and
`012_reconciliation_processed_events.sql`), from the repository root:

```bash
for f in api/src/lib/migrations/*.sql; do
  docker compose exec -T db psql -U paylink -d paylink < "$f"
done
```

Migration `012` is safe to re-run on a database that already has the
older intake/processed tables: it adds the outbox/report columns and
fails loudly if a pre-existing table has a partial/different shape.
Later runs against the same database volume do not need this step
again. On an existing database, back it up first and apply only the
pending migrations, in filename order. If a future release applies
migrations automatically on startup, do not also run them by hand;
follow that release's notes instead.

## Health check

```bash
curl http://localhost:3000/health
docker compose ps
docker compose logs --tail=100 app
```

## CI/CD

GitHub Actions runs lint, the TypeScript build, tests with coverage,
and a Docker image build on pushes and pull requests. Pushes to `main`
also publish the API image to GHCR. The workflow does not deploy to a
production host automatically; local deployment is the root Compose
stack above.

## Production notes

- Configure strong JWT and database secrets; never commit production
  secrets. Review `api/.env.example` for the required variables.
- Back up the database before applying migrations.
- Configure production PostgreSQL, Redis and biller endpoints instead
  of the mock billers and local defaults.
- Verify `/health` and the API logs after deployment.
- Settlement uploads require `billerCode` (one settlement file
  belongs to one biller). Send `fileComplete: true` only for the
  biller's complete file for a past settlement date; that is the
  only case where absence from the file resolves an Unknown payment
  as failed. At startup the API registers consumers and tries to
  create/confirm the Redis consumer group before accepting HTTP
  traffic; if Redis is down at boot it logs the failure, still
  starts, and durable publishes re-ensure the group before XADD and
  fail into the outbox instead of being hidden by fallback. The
  settlement outbox relay (`RECONCILIATION_RELAY_*` in
  `api/.env.example`) retries unpublished/unprocessed intakes and
  unnotified resolution notifications; after the attempt cap an
  intake is marked dead (`publish_dead_at`, `last_publish_error`)
  and repeating the same UUID `Idempotency-Key` revives it. The same
  file under a different key returns the original intake/report.

## Rollback

See [rollback.md](rollback.md) for rollback instructions and database
migration precautions.
