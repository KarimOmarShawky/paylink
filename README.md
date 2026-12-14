# PayLink

Bill-payment wallet backend — Year Work Project (Phase 2).

PayLink lets a customer top up a wallet, hold funds, and pay a bill.
On `main` today the biller call goes to a simulated biller; the real biller
catalog/integration is still in an open pull request (see "Not on main yet"
below). Money is tracked in a signed ledger (no balance column); every
payment follows an explicit state machine, and every money-moving request
is idempotent.

## Stack

- **Express 5 + TypeScript** on Node.js
- **PostgreSQL 16** — exact `NUMERIC(19,2)` money, ledger-derived balances
- **Redis 7** — idempotency cache today; **Redis Streams** is the planned
  event bus for asynchronous notifications/reconciliation events
- **Docker Compose** for the full local stack, **GitHub Actions** for CI

## Run it

Honest status: the brief asks for a README that lets a stranger run the
system with two commands. That is **not true yet** — starting the containers
takes the two commands below, but on a fresh database a third, manual
first-run step (applying the SQL migrations) is still required before the
user/payment endpoints work, because migrations are not applied
automatically. Until migration-on-startup (or an equivalent one-command
setup) lands, do not describe this as a two-command run.

```bash
cd api
docker compose up --build
```

That starts the API on <http://localhost:3000> with PostgreSQL and Redis.
Optional check that it is alive:

```bash
curl http://localhost:3000/health
```

### First run only: create the tables (manual step 3)

Migrations are plain SQL in `api/src/lib/migrations/` and are not applied
automatically yet, so on a fresh database the API starts and `/health`
answers, but the user/payment endpoints fail until the tables exist.
Run the migrations once, in filename order (`001_user.sql`,
`002_wallet.sql`, `003_ledger.sql`, `005_payment.sql`, `006_fee.sql` —
there is no `004` on main yet; that number is taken by the open biller
PR #36), from inside the `api/` folder you are already in:

```bash
for f in src/lib/migrations/*.sql; do
  docker compose exec -T db psql -U paylink -d paylink_db < "$f"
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
| `fee` | Fee calculation endpoint (`POST /fees/calculate`), fee rules and promotions, and agent commission *calculation*. Note: on main the payment flow does not call this calculator yet (see below), and crediting commission to the agent's wallet (FR-17) is not on main either |

### Not on main yet (open pull requests)

None of the following is on `main`; do not rely on it when running the
stack above. Each lands only when its PR is reviewed and merged:

- **Fee wiring + charge/fee ledger split — PR #34.** On main,
  `payments.routes.ts` builds a fee calculator from the fee module but does
  not pass it to `PaymentsService`, so payments created through the API
  currently get `fee_amount = 0.00`. #34 wires the calculator in and splits
  the completion ledger entries (see "Hold / charge / fee" below).
- **Notifications — PR #35** (migration `007`; prepared fix superseding
  #31). No SMS/email/push is sent by main today.
- **Biller catalog + integration — PR #36** (migration `004`; prepared
  rebase of Amal's #25, superseding #22/#25). Until it merges, payments use
  the simulated biller, not ElectroCo/AquaCo/TopUpNet adapters.
- **Refunds (FR-27) — PR #38** (migration `008`; prepared fix for #33).
  There is no refund endpoint on main.
- **Agent commission crediting (FR-17) — PR #39** (migration `009`).
  Commission is calculated by the fee module, but no commission is
  credited to any agent wallet on main; #39 is also meant to merge after
  #34, because commission is a percentage of the fee #34 wires in.

## Key design points

- **Idempotency** is bound to the authenticated user; the same key with a
  different body returns `409`.
- **Lock order** is always wallet row first, then payment row (deadlock-safe).
- **Hold / charge / fee**: a payment holds `amount + fee` in the held bucket
  and, on refusal, the full held total is released back to available. On
  completion, **main today** settles the held total exactly once as a single
  `charge` entry of `-total_amount`, plus a `fee` entry of `0.00` when
  `fee_amount > 0` — so per-type ledger sums do **not** show real fee income
  yet (and through the API the fee is currently `0.00` anyway, per PR #34
  above). The split settlement — `charge` for the bill amount and `fee`
  for `-fee_amount`, summing to the same `-total_amount` — is PR #34,
  still open, not main behaviour.
- **Unknown payments** keep funds held and are re-queried automatically
  (with a configurable retry command for the status query); they are never
  auto-refunded.
- **Limits, biller timeout, and retry delays** live in environment config
  (see `api/.env.example`), not in code.
- **Service codes** for the fee module are the seeded fee-rule types:
  `electricity` and `water` (fixed 2.50 EGP), `mobile_topup` (1.5%,
  minimum 1 EGP), and `internet` (tiered 2/4 EGP). An unknown service
  code has no fee rule, so `POST /fees/calculate` for it returns `404`.
  Payment creation does not call the fee calculator on main yet (PR #34),
  so these rules do not yet change a payment's `fee_amount`.

## Docs

- Architecture and ADRs: `docs/`
- Requirements: `docs/requirements.md` (also restored at `api/requirements.md`)
- API code: `api/src/` (`modules/`, `lib/`, `routes.ts`)
