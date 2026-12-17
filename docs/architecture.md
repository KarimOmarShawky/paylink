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

Reconciliation runs when one biller's complete daily settlement file
arrives. `billerCode` is required. A support/admin upload is recorded
and audit-logged in the database first, then published durably as
`SettlementFileReceived` to Redis Streams after the transaction
commits: the consumer group is created/confirmed before XADD, a Redis
failure is not hidden by in-process fallback, and `published_at` means
XADD succeeded. An outbox relay republishes intake rows that never
reached Redis or produced no report within the grace period, with
lease/backoff/attempt cap; republishing is idempotent. The consumer
verifies the event against the recorded intake row, so a forged Redis
entry cannot invent an uploader identity.

The consumer compares the file only within that biller's scope
(references belonging to another biller are `biller_mismatch`
differences) and creates the report exactly once per event ID. Under
brief 2.5 it also resolves Unknown payments from settlement evidence
through Payment Processing's public interface, inside the same
transaction as the processed marker, report and audit rows: paid
completes (charge/fee/commission), failed or absence from the file
for a settlement date on/after creation fails and releases the hold.
Notifications are published after commit (ADR-004). Amount/biller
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
