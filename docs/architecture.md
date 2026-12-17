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

Reconciliation runs when a settlement file arrives. A support/admin
upload is recorded in the database first, then published as
`SettlementFileReceived` to Redis Streams after the transaction
commits; the consumer verifies the event against the recorded intake
row and creates the difference report exactly once per event ID. It
does not listen to payment events. Reports are flagging-only:
publishing a reconciliation result back to Payment Processing to
update Unknown payments is not implemented yet, so an Unknown payment
waits for a human decision instead of being settled automatically.

For Unknown payments, the customer receives a response saying the payment is still being processed.

## 5. Confirmed by the brief

- Use a layered or hexagonal modular monolith first.
- Have at least six modules with their own packages, tests, and public interfaces.
- Notifications and Reconciliation should become event-driven or service-based.
- Notify customers about completed and failed payments.
- Retry failed notifications three times.
- Reconciliation compares settlement files with PayLink records.
- Holds must be captured or released only once, and duplicate callbacks must be ignored.
