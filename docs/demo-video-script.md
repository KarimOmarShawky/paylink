# Demo Video Script (8 minutes)

Prepare before recording: the root Compose stack is running and
healthy, one customer is registered with money in the wallet, an
admin/support user is ready for refund approval and reconciliation,
and terminal/Postman requests are saved in order. Use a fresh demo
user and hide secrets/tokens on screen. Do one full rehearsal first.

| Time | Show | Say |
|---|---|---|
| 0:00-0:40 | Repository and `docs/architecture.md` module table | "This is PayLink, our bill-payment wallet backend. A customer tops up a wallet and pays bills from it. We built it with Express and TypeScript, PostgreSQL, and Redis. It is one application with eight modules: a modular monolith." |
| 0:40-1:20 | `docker compose ps`, then `curl http://localhost:3000/health` | "From a fresh clone, two commands start the full stack: the API, PostgreSQL, Redis, and three mock billers. Migrations and seed run automatically before the API opens its port. The health check returns OK." |
| 1:20-2:10 | Register, log in, top up, show balance/history | "Registration creates the account and an empty wallet together. I log in, top up the wallet, and show the balance. The balance is computed from ledger entries, so every pound can be traced." |
| 2:10-3:20 | List billers, ElectroCo inquiry, pay with `Idempotency-Key`, show Completed payment and notification | "Inquiry shows the bill amount, our fee, and the total before I pay. The idempotency key means sending the request twice can never charge twice. The system holds the money first, calls the biller, then settles charge and fee as ledger entries." |
| 3:20-4:20 | Failed payment being refunded: AquaCo refusal or support-approved refund; show money back in wallet | "This payment fails at the biller, so the full held total is released back to the wallet. A failed payment is refunded automatically; an approved refund of a completed payment returns the bill amount and PayLink keeps the fee." |
| 4:20-5:10 | `adapters/` folder; ElectroCo/AquaCo/TopUpNet briefly | "Each biller speaks a different language: ElectroCo is signed REST, AquaCo is SOAP XML, and TopUpNet answers later with a callback. The Adapter pattern gives one internal contract and one adapter per biller." |
| 5:10-6:10 | `payments.state.ts`; payment by reference; Unknown explanation | "Every payment follows a state machine. If a biller does not answer in time, the payment becomes Unknown and the money stays held. We never refund on a guess; the system re-queries and reconciliation can resolve it from evidence." |
| 6:10-7:00 | Settlement-file upload, reconciliation report, audit log | "Each biller sends a daily settlement file. Reconciliation compares it with our records, reports differences, and resolves Unknown payments only from definite evidence. Everything is written to an audit log." |
| 7:00-7:40 | Pipeline: GitHub Actions run, coverage artifact; local deploy job and health check **only if a green `local-deploy` run on `main` was actually seen before recording** | If proven: "On every push, the pipeline lints, builds, tests with coverage, and builds the image. On main, it publishes the image and deploys the full stack locally on the self-hosted runner, then runs a health check. Rollback steps are documented." If not proven yet, say instead: "On every push, the pipeline lints, builds, tests with coverage, and builds the image; on main it publishes the image. The local deploy job is prepared for a self-hosted runner, and until that runner is registered we start the same Compose stack by hand, as you saw." |
| 7:40-8:00 | Repository/team closing | "PayLink holds money before it calls the biller, never charges twice, and never guesses. Thank you." |

Do not claim a green pipeline, test count, coverage number, or local
deploy that was not actually seen in the recorded run. The
`local-deploy` job is not in the repository until the CI patch is
applied and a runner labelled `paylink-local` is registered and a push
to `main` has run it green (see deployment.md); before that proof, use
the conditional wording in the 7:00-7:40 row and show the manual
Compose start instead.


## Local admin login for the demo

Use the Compose demo admin only on the local stack:
`admin@paylink.local` / `Admin123456!`. It is created idempotently on
startup from `ADMIN_EMAIL` / `ADMIN_PASSWORD`; do not use or show this
credential outside the local demo.
