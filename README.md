# PayLink

Bill-payment wallet backend — Year Work Project (Phase 2).

PayLink lets a customer top up a wallet, hold funds, and pay a bill.
Payments execute through the real Biller Integration adapters
(ElectroCo/AquaCo/TopUpNet), not the simulated biller, which remains only
as a test default. Money is tracked in a signed ledger (no balance
column); every payment follows an explicit state machine, and every
money-moving request is idempotent.

## Stack

- **Express 5 + TypeScript** on Node.js
- **PostgreSQL 16** — exact `NUMERIC(19,2)` money, ledger-derived balances
- **Redis 7** — idempotency cache and the **Redis Streams** event bus
  for asynchronous notification and reconciliation events
- **Docker Compose** for the full local stack, **GitHub Actions** for CI

## Run it

From a fresh clone, two commands start the full local stack:

```bash
cd paylink
docker compose up --build
```

Run it from the repository root: the root Compose file starts the API
on <http://localhost:3000> with PostgreSQL, Redis and the three mock
billers (ElectroCo, AquaCo, TopUpNet). The Compose file inside `api/`
starts only the API, PostgreSQL and Redis, without the mock billers.
On startup, before the API opens its port, it applies any pending SQL
migrations in numeric filename order (`001` through `013`, including
`011` notification dedupe, `012` reconciliation events and `013`
dynamic transaction limits) and checks
the idempotent seed (biller catalog, services/input fields, and
default fee rules). Applied migrations are recorded with checksums in
`schema_migrations`; an existing manually migrated database is
baselined instead of being recreated, and a failed migration stops
startup with a clear error. Future numbered migrations are discovered
automatically. No manual migration or seed step is needed on a fresh
database.

Open the demo frontend at <http://localhost:3000/demo>. It can
register and log in a customer, top up the wallet, pay an ElectroCo
electricity bill, show available/held balance and the payment result,
and load transaction limits after logging in as the local demo admin.
It is served by the API on the same origin, so the two-command startup
above is unchanged and no CORS setup is needed. The interface uses a
small design system and section layout (customer, wallet, bill payment,
admin, plus agent/support/report placeholders) so it can grow into the
full product after the demo video without rebuilding the page.

The real frontend lives in `web/` (React + TypeScript + Vite, English
only). The same two-command startup builds and serves it at
<http://localhost:8080>; its nginx proxies `/api` to the API service,
so no CORS setup is needed. It covers customer wallet/top-up/ledger,
biller catalog with fee preview before paying, payment lookup and
refunds, notifications, and role-gated agent, support, admin and
reports screens, with **Produced by** team names only. For frontend
development instead: `cd web && npm install && npm run dev`, then open
<http://localhost:5173> (Vite proxies `/api` to `http://localhost:3000`).

Optional check that it is alive:

```bash
curl http://localhost:3000/health
```

The Compose defaults are for local development only. Override
`JWT_SECRET` and the biller secrets with long random values outside
local development.

For the local demo, startup also creates one admin account from
`ADMIN_EMAIL` / `ADMIN_PASSWORD` in Compose if it does not already
exist: `admin@paylink.local` / `Admin123456!`. This is a local demo
credential only. Outside local development, set a strong unique
`ADMIN_PASSWORD` or set `ADMIN_EMAIL=` and `ADMIN_PASSWORD=` to skip
admin bootstrap. An existing account is never promoted or overwritten.

### Run without Docker

```bash
cd api
cp .env.example .env   # set DATABASE_URL and JWT_SECRET
npm install
npm run dev
```

You need PostgreSQL and Redis running locally for this mode. The API
still applies pending migrations and the idempotent seed before it
starts listening. `npm run migrate:dev` runs the same migration and
seed step without starting the API.

## Tests

```bash
cd api
npm test
npm run build
```

The Postgres integration tests run only when `TEST_DATABASE_URL` is set;
without it they are skipped.

## Modules on main

| Module | What it does |
|---|---|
| `user` | Register (creates an empty wallet atomically), login (JWT), upgrade, block/unblock |
| `wallet` | Top-up by card / agent cash, owner-only, mandatory `Idempotency-Key` |
| `ledger` | Signed entries, available/held buckets, balance and history derived from entries |
| `payments` | State-pattern life cycle, hold → biller call → charge/release, Unknown recovery with re-query at 1/5/15 minutes, FR-18/FR-24 dynamic limits, retry command for payment status queries |
| `fee` | Fee calculation endpoint (`POST /fees/calculate`), fee rules and promotions, and agent commission calculation (40% of the fee). The payment flow calls this calculator, and commission is credited to the agent's wallet when an agent-assisted payment completes (FR-17) |
| `biller` + `biller_integration` | Biller catalog, bill inquiry (FR-8), TopUpNet callback (FR-14), and the ElectroCo/AquaCo/TopUpNet adapters that execute payments and re-query Unknown ones |
| `notification` | SMS/push/email notifications for settled payments (FR-22/FR-23), subscribed to payment-settled events |
| `refunds` | Customer refund requests for completed payments, support-approved (FR-27); an approved refund returns the bill amount only, PayLink keeps the fee |
| `fraud` | Velocity rule (FR-19): more than 5 payments in 60 seconds blocks the account for 10 minutes (config) |
| `audit` | Append-only audit log of money movements and admin actions (FR-25), support/admin read |
| `reconciliation` | One biller's settlement-file intake over Redis Streams, comparison reports, and Unknown resolution from settlement evidence (FR-26) |

## Key design points

- **Idempotency** is bound to the authenticated user; the same key with a
  different body returns `409`.
- **Lock order** is always wallet row first, then payment row (deadlock-safe).
- **Hold / charge / fee**: a payment holds `amount + fee` in the held bucket
  and, on refusal, the full held total is released back to available. On
  completion the held total settles exactly once as split entries:
  `charge` for the bill amount and `fee` for `-fee_amount`, summing to
  `-total_amount`, so per-type ledger sums show real fee income. An
  agent-assisted payment also credits the agent's commission (40% of the
  fee) in the same transaction.
- **Unknown payments** keep funds held and are re-queried automatically
  (with a configurable retry command for the status query). They are
  never refunded on a guess: only a definite biller answer or
  settlement evidence resolves them. An explicit settlement paid
  entry completes the payment (charge/fee/commission) and an
  explicit failed entry fails it and releases the hold. Absence
  from the file only fails an Unknown payment created on the
  settlement date when the upload attests `fileComplete: true`,
  the file is non-empty and that date has already ended in
  Africa/Cairo; absence from today's or an unattested file is only
  flagged. Amount/biller mismatches and Hard Case 7 stay flagged
  for support.
- **Transaction limits** are stored in the database and can be updated by
  an admin through `PATCH /limits` without redeploying (FR-24). Biller
  timeout and retry delays live in environment config
  (see `api/.env.example`), not in code.
- **Service codes** for the fee module are the seeded fee-rule types:
  `electricity` and `water` (fixed 2.50 EGP), `mobile_topup` (1.5%,
  minimum 1 EGP), and `internet` (tiered 2/4 EGP). An unknown service
  code has no fee rule, so `POST /fees/calculate` for it returns `404`.
  Payment creation calls the fee calculator (service codes are matched
  case-insensitively), so these rules set a payment's `fee_amount`.

## Docs

- Architecture and ADRs: `docs/`
- Requirements: `docs/requirements.md` (the single requirements copy)
- API code: `api/src/` (`modules/`, `lib/`, `routes.ts`)

## Deployment

See [Deployment Guide](docs/deployment.md) for setup, migrations, health checks, CI/CD, and rollback instructions.
