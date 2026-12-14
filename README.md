# PayLink

Bill-payment wallet backend — Year Work Project (Phase 2).

PayLink lets a customer top up a wallet, hold funds, and pay bills through
biller integrations. Money is tracked in a signed ledger (no balance column);
every payment follows an explicit state machine, and every money-moving
request is idempotent.

## Stack

- **Express 5 + TypeScript** on Node.js
- **PostgreSQL 16** — exact `NUMERIC(19,2)` money, ledger-derived balances
- **Redis 7** — idempotency cache today; **Redis Streams** is the planned
  event bus for asynchronous notifications/reconciliation events
- **Docker Compose** for the full local stack, **GitHub Actions** for CI

## Run it (2 commands)

```bash
cd api
docker compose up --build
```

That starts the API on <http://localhost:3000> with PostgreSQL and Redis.
Check it is alive:

```bash
curl http://localhost:3000/health
```

### First run only: create the tables

Migrations are plain SQL in `api/src/lib/migrations/` and are not applied
automatically yet, so on a fresh database the API starts and `/health`
answers, but the user/payment endpoints fail until the tables exist.
Run the migrations once, in filename order (`001_user.sql`,
`002_wallet.sql`, `003_ledger.sql`, `005_payment.sql`, `006_fee.sql`),
from inside the `api/` folder you are already in:

```bash
for f in src/lib/migrations/*.sql; do
  docker compose exec -T db psql -U paylink -d paylink_db < "$f"
done
```

### Run without Docker

```bash
cd api
cp .env.example .env   # set DATABASE_URL and JWT_SECRET
npm install
npm run dev
```

You need PostgreSQL and Redis running locally for this mode.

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
| `payments` | State-pattern life cycle, hold → biller call → charge/release, Unknown recovery with re-query at 1/5/15 minutes, FR-18 limits from config, retry command for payment status queries |
| `fee` | Fee calculation (`POST /fees/calculate`), fee rules and promotions, agent commission calculation (crediting the agent's wallet, FR-17, is not wired yet) |

Still in open pull requests, not on main yet: notifications and the biller
catalog/integration. They join main through the merge order in the project
docs; until then payments use the simulated biller.

## Key design points

- **Idempotency** is bound to the authenticated user; the same key with a
  different body returns `409`.
- **Lock order** is always wallet row first, then payment row (deadlock-safe).
- **Hold / charge / fee**: a payment holds `amount + fee` in the held bucket.
  On completion the held total is settled exactly once, split into a
  `charge` entry for the bill amount and a `fee` entry for the fee, so ledger
  sums by entry type show the real fee. On refusal the full held total is
  released back to available.
- **Unknown payments** keep funds held and are re-queried automatically
  (with a configurable retry command for the status query); they are never
  auto-refunded.
- **Limits, biller timeout, and retry delays** live in environment config
  (see `api/.env.example`), not in code.
- **Service codes** for payments/fees are the seeded fee-rule types:
  `electricity` and `water` (fixed 2.50 EGP), `mobile_topup` (1.5%,
  minimum 1 EGP), and `internet` (tiered 2/4 EGP). An unknown service
  code has no fee rule, so fee calculation for it returns `404`.

## Docs

- Architecture and ADRs: `docs/`
- Requirements: `docs/requirements.md` (also restored at `api/requirements.md`)
- API code: `api/src/` (`modules/`, `lib/`, `routes.ts`)
