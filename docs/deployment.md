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

Migrations are applied automatically on startup. Before the API
opens its port, it applies any pending SQL files in
`api/src/lib/migrations/` in numeric filename order (`001` through
`012`, including `011_notification_dedupe_index.sql` and
`012_reconciliation_processed_events.sql`), then checks the
idempotent seed. Applied migrations are recorded with checksums in
`schema_migrations`; an existing manually migrated database is
baselined instead of being recreated, a partially present known
migration stops startup with a clear error, and future numbered
migrations are discovered automatically. Do not also run the
migrations by hand. Set `RUN_MIGRATIONS_ON_STARTUP=false` only when
an external process owns migrations; `npm run migrate` (built) or
`npm run migrate:dev` (from `api/`) runs the same migration and seed
step without starting the API.

Migration `012` is safe to re-run on a database that already has the
older intake/processed tables: it adds the outbox/report columns and
fails loudly if a pre-existing table has a partial/different shape.
On an existing database, back it up first; the runner applies only
pending migrations, in filename order.

## First admin account

There is no public endpoint that creates an admin. On startup, after
migrations and seed and before the API opens its port, the API checks
`ADMIN_EMAIL` and `ADMIN_PASSWORD`. If both are set and no account uses
that email, national ID, or phone number, it creates one verified
`admin` user with an empty wallet and stores only a bcrypt password
hash. If the account already exists, startup leaves its role and
password unchanged. If either value is missing, or the password is
shorter than 12 characters or a common weak password, bootstrap is
skipped with a warning and no password is logged.

The root and `api/` Compose files provide a local demo admin,
`admin@paylink.local` / `Admin123456!`, so a fresh clone can log in as
admin for refund approval and reconciliation. Those defaults are for
local development only. Outside local development, override them with
a strong unique password or set `ADMIN_EMAIL=` and `ADMIN_PASSWORD=`
to disable bootstrap. `npm run create-admin` (built) or
`npm run create-admin:dev` (from `api/`) runs migrations and the same
idempotent bootstrap without starting the API.

## Health check

```bash
curl http://localhost:3000/health
docker compose ps
docker compose logs --tail=100 app
```

## CI/CD

GitHub Actions runs lint, the TypeScript build, tests with coverage
(uploaded as the `coverage-report` artifact), and a Docker image build
on pushes and pull requests. Pushes to `main` also publish the API
image to GHCR.

### Local deploy job

The brief asks that a push to `main` also deploys the full stack
locally (self-hosted runner or Compose on a team laptop) and runs a
health check. That `local-deploy` job is in
`.github/workflows/ci.yml`: it runs only on pushes to `main`, after
the Docker job, on a runner labelled `paylink-local`; it starts the
root Compose stack (`docker compose up --build -d`) and polls
`GET /health` until the API answers.

Two conditions before it can run green:

1. **Register the self-hosted runner.** On GitHub: repository
   **Settings -> Actions -> Runners -> New self-hosted runner**, pick
   the laptop's operating system, and follow the commands GitHub shows
   on that page on the laptop itself, adding the label `paylink-local`
   when the configuration step asks for labels. The registration token
   GitHub shows is entered only on that laptop / that GitHub page:
   never paste it into chat, a commit, or this repository. The laptop
   needs Docker Desktop running and must stay on and connected while
   the job runs; if no runner is registered or online, the
   `local-deploy` job waits in the queue and nothing is deployed.
2. **Bash on the runner.** The health-check step runs with
   `shell: bash`, so a Windows runner needs Git Bash available to the
   runner service.

Until a push to `main` has run `local-deploy` green, the report and
demo video should say the job is in the pipeline but not yet proven
on the runner, and show the manual Compose start. The workflow never
deploys to a production host automatically.

Coverage note: the pipeline reports coverage and uploads the artifact.
The brief's 70% line-coverage target is on domain logic
(`*.service.ts`, `payments.state.ts`, `reconciliation.compare.ts`).
Measured locally on 2026-12-18 on this branch: 282 tests passing,
53.33% lines overall and 83.79% on domain files, so the domain
target is met. The coverage summary step prints the domain percentage
and warns if it drops below 70%; it is a warning, not yet a hard
gate.

See [deployment-comparison.md](deployment-comparison.md) for the local
deployment compared with two cloud options, and
[demo-video-script.md](demo-video-script.md) for the 8-minute demo.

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
