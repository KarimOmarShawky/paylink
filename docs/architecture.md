# PayLink Architecture


## 1. Architecture
- Layered Modular Monolith: One application divided into clear modules.
- Event-Driven Communication: Modules use direct calls for the main payment flow and events for asynchronous communication.
- Redis Streams: Used to publish, store, and receive events.
- No separate microservices: All modules remain inside the same application.

## 2. Why This Architecture?
The brief allows a layered or hexagonal modular monolith and asks for at least six separate modules.

The modules have their own packages, tests, and public interfaces. This keeps them separate and makes changes easier.

Notifications and Reconciliation use events. The main payment flow uses direct calls because its steps must happen in order, including holding funds before contacting the biller.

## 3. Modules
| Module | Responsibility |
|---|---|
| Accounts and Wallet | Accounts, wallets, ledger, holds, top-ups, refunds |
| Biller Catalog | Billers, services, required fields, limits |
| Payment Processing | Payment flow and payment states |
| Biller Integration | Biller APIs, adapters, callbacks, retries |
| Fees and Commissions | Fees and agent commissions |
| Notifications | SMS, email, push messages and retries |
| Fraud Checks | Payment checks and limits |
| Reconciliation | Compare settlement files with payment records and report differences |

## 4. Communication

### Direct calls
Payment Processing calls these modules through their public interfaces:
- Accounts and Wallet
- Biller Catalog
- Fees and Commissions
- Fraud Checks
- Biller Integration
These calls are used for the ordered payment steps.

The TopUpNet callback also reaches Payment Processing through a small interface defined by Payment Processing.

### Events

| Event | Published by | Listener |
|---|---|---|
| PaymentCompleted | Payment Processing | Notifications |
| PaymentFailed | Payment Processing | Notifications |
| PaymentRejected | Payment Processing | Notifications |
| SettlementFileReceived | Reconciliation intake (`POST /reconciliation/settlement-files`) | Reconciliation consumer |

Reconciliation runs when one biller's daily settlement file
arrives. `billerCode` is required, and `fileComplete` attests the
file is that biller's complete list for the settlement date. A support/admin upload is recorded
and audit-logged in the database first, then published durably as
`SettlementFileReceived` to Redis Streams after the transaction
commits: the consumer group is created/confirmed before XADD, a Redis
failure is not hidden by in-process fallback, and `published_at` means
XADD succeeded. An outbox relay republishes intake rows that never
reached Redis or produced no report within the grace period, with
lease/backoff/attempt cap, after which the intake is marked dead
(`publish_dead_at` + last error) instead of silently dropped, and a
manual retry revives it; republishing is idempotent. The same file
under a different Idempotency-Key is recognised by fingerprint and
returns the original intake/report. The consumer
verifies the event against the recorded intake row, so a forged Redis
entry cannot invent an uploader identity.

The consumer compares the file only within that biller's scope
(references belonging to another biller are `biller_mismatch`
differences) and creates the report exactly once per settlement
file, from one repeatable-read snapshot shared with the report
transaction. Under brief 2.5 it also resolves Unknown payments from
settlement evidence through Payment Processing's public interface,
inside the same transaction as the processed marker, report and
audit rows: an explicit paid entry completes
(charge/fee/commission) and an explicit failed entry fails and
releases the hold. Absence only fails an Unknown payment created on
the settlement date when the file is attested complete
(`fileComplete: true`), non-empty and for a date before today in
Africa/Cairo; absence from today's, an empty or an unattested file
is flagged only, because it does not prove the biller never
received the money. Resolved payments count once, in
`resolvedCount`, not also as differences. Notifications are
published durably after commit (ADR-004): `notified_at` is set only
after the durable publish succeeds, and a recovery sweep retries
unnotified resolutions. Amount/biller
mismatches, completed-missing, refunded/failed listed paid (Hard Case
7) and duplicates remain flagged differences with no money movement.
It does not listen to payment events.

For Unknown payments, the customer receives a response saying the payment is still being processed.

## 5. Confirmed by the brief

- Use a layered or hexagonal modular monolith first.
- Have at least six modules with their own packages, tests, and public interfaces.
- Notifications and Reconciliation should become event-driven or service-based.
- Notify customers about completed and failed payments.
- Retry failed notifications three times.
- Reconciliation compares settlement files with PayLink records.
- Holds must be captured or released only once, and duplicate callbacks must be ignored.
