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

Honest status: the brief asks for a README that lets a stranger run the
system with two commands. That is **not true yet** — starting the containers
takes the command below, but on a fresh database a manual
first-run step (applying the SQL migrations) is still required before the
user/payment endpoints work, because migrations are not applied
automatically. Until migration-on-startup (or an equivalent one-command
setup) lands, do not describe this as a two-command run.

```bash
docker compose up --build
```

Run it from the repository root: the root Compose file starts the API
on <http://localhost:3000> with PostgreSQL, Redis and the three mock
billers (ElectroCo, AquaCo, TopUpNet). The Compose file inside `api/`
starts only the API, PostgreSQL and Redis, without the mock billers.
Optional check that it is alive:

```bash
curl http://localhost:3000/health
```

### First run only: create the tables (manual step 3)

Migrations are plain SQL in `api/src/lib/migrations/` and are not applied
automatically yet, so on a fresh database the API starts and `/health`
answers, but the user/payment endpoints fail until the tables exist.
Run the migrations once, in filename order (`001` user through `012`
reconciliation events, including `004` biller catalog, `007`
notifications, `008` refund requests, `009` agent commission and
`011` notification dedupe), from the repository root:

```bash
for f in api/src/lib/migrations/*.sql; do
  docker compose exec -T db psql -U paylink -d paylink < "$f"
done
```

Later runs against the same database volume do not need this step again,
but a fresh clone / fresh volume always does.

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
- **Limits, biller timeout, and retry delays** live in environment config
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
