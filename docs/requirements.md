# PayLink Requirements Pack (Phase 1)

## 1. Problem Summary

PayLink is a company in Egypt, similar to Fawry or Vodafone Cash. Millions of people use it every month to pay utility bills (electricity, water, mobile and internet) from a digital wallet. They pay through the mobile app or through agents, who are small shops with a PayLink terminal. Customers want to avoid queues, and billers (the utility companies) want to be paid quickly and correctly.

PayLink earns money from a small service fee on each payment and pays commission to agents. Because it holds customers' money in wallets, it carries a heavy responsibility. A double charge, or a charge for a payment the biller never received, would cost PayLink trust and money and could attract regulators.

Management wants a new backend that is correct with money, easy to extend with new billers, and ready for the busiest day of the month. In a normal payment the system:

1. identifies the customer and checks their limits;
2. asks the biller for the bill;
3. adds the service fee and shows the total;
4. runs fraud checks;
5. holds the money in the wallet;
6. calls the biller with a unique reference;
7. turns the hold into a final charge when the biller confirms (crediting PayLink's fee income and the agent commission, if any);
8. sends a receipt by SMS and push notification;
9. compares its records with the biller's nightly settlement file.

Every step can fail, and most of the project is about what the system does when it does. Billers use different formats and behaviours: ElectroCo (fast REST/JSON), AquaCo (slower SOAP-style XML), TopUpNet (asynchronous REST/JSON with a callback) and NetCo (daily batch CSV, optional). The system must absorb a later ElectroCo API v2 change, in which field names change, amounts move from pounds to piasters and requests must be signed, by changing only the ElectroCo integration.

The system must have at least 6 modules: Accounts and Wallet, Biller Catalog, Payment Processing, Biller Integration, Fees and Commissions, and Notifications. Fraud Checks and Reconciliation are extra modules. Every payment is in exactly one state (Initiated, FundsHeld, SentToBiller, Completed, Failed, Unknown, Rejected, Refunded) and may only follow the allowed transitions. All money uses exact decimal types, and business numbers live in configuration, not in code.

## 2. Stakeholders

| Stakeholder | Role / interest |
|---|---|
| Customers | Pay utility bills from their wallet without queueing. Need correct charges, clear reasons for failures, and notifications. Basic or verified accounts with different limits. |
| Agents | Run small shops with a PayLink terminal. Pay bills on behalf of customers and earn 40% of the service fee as commission. |
| Billers: ElectroCo (electricity), AquaCo (water), TopUpNet (mobile top-up), NetCo (internet, optional) | Issue bills and want to be paid fast and correctly. Provide inquiry and payment interfaces and a daily settlement file. |
| PayLink management | Earns money from service fees. Wants a backend that is correct with money, easy to extend with new billers, and ready for the busiest day of the month. |
| Admin | Adds, edits and disables billers and services. Edits fee and limit values without redeploying. Views daily totals. |
| Support employee | Searches payments by reference and sees their full history. Blocks and unblocks accounts. Reviews reconciliation differences. Approves refund requests. |
| SMS provider (notification channel) | Delivers SMS messages. May be down, which triggers the retry rules. |
| Regulators | May get involved if customers are charged twice or charged for payments the biller never received. |
| Engineering team (students) | Builds PayLink, using AI at every step and applying lecture and lab concepts. |

## 3. Functional Requirements – 25 User Stories

### US-01 – Register as a customer
**Priority:** Must (FR-1)
**As a** customer, **I want to** register, **so that** I can use PayLink with a basic verification level.<br><br>
**Acceptance Criteria**
- **Given** a person who is not yet registered, **When** they register, **Then** a customer account and a wallet are created with the verification level "basic".
- **Given** a registered basic customer, **When** the system checks their daily payment limit, **Then** the limit applied is 5,000 EGP.

### US-02 – Upgrade a customer to verified
**Priority:** Should (FR-2)
**As a** customer, **I want to** be upgraded to verified, **so that** my limits are raised.<br><br>
**Acceptance Criteria**
- **Given** a customer with level "basic", **When** they are upgraded to "verified", **Then** their level is stored as "verified".
- **Given** a verified customer, **When** the system checks their daily payment limit, **Then** the limit applied is 30,000 EGP.

### US-03 – View wallet balance and transaction history
**Priority:** Must (FR-3, FR-5)
**As a** customer, **I want to** see my available balance, held balance and transaction history, **so that** I know where my money is.<br><br>
**Acceptance Criteria**
- **Given** a customer with ledger entries, **When** they view their wallet, **Then** the available balance and the held balance are shown, each computed as the sum of its ledger entries.
- **Given** any operation that changes a balance (top-up, hold, charge, release, refund, commission), **When** it is applied, **Then** a ledger entry is created and no balance is overwritten directly.
- **Given** a customer with past transactions, **When** they view their history, **Then** all their ledger-based transactions are listed.

### US-04 – Top up the wallet
**Priority:** Must (FR-4)
**As a** customer, **I want to** top up my wallet by simulated card or agent cash, **so that** I have funds to pay bills.<br><br>
**Acceptance Criteria**
- **Given** a customer with a wallet, **When** they top up by simulated card, **Then** a ledger entry credits the wallet and the available balance increases by that amount.
- **Given** a customer with a wallet, **When** they top up through agent cash, **Then** a ledger entry credits the wallet and the available balance increases by that amount.

### US-05 – Manage billers and services
**Priority:** Must (FR-6)
**As an** admin, **I want to** add, edit and disable billers and services, **so that** the catalog stays up to date.<br><br>
**Acceptance Criteria**
- **Given** an admin, **When** they add a biller or service with its required input fields and minimum and maximum amounts, **Then** it appears in the catalog as active.
- **Given** an active biller, **When** an admin disables it, **Then** it is marked disabled and customers cannot start a payment to it.
- **Given** any add, edit or disable action, **When** it completes, **Then** an audit log record is written with who, when and why.

### US-06 – List billers and run a bill inquiry
**Priority:** Must (FR-7, FR-8)
**As a** customer, **I want to** see the billers with their required input fields and run a bill inquiry, **so that** I can see the amount, fee and total before paying.<br><br>
**Acceptance Criteria**
- **Given** active billers in the catalog, **When** a customer opens the biller list, **Then** each biller is shown with the input fields it requires (for example meter number or phone number).
- **Given** a customer who enters a valid meter number for ElectroCo, **When** they run an inquiry, **Then** the bill amount (for example 350.00 EGP), the service fee (for example 2.50 EGP) and the total (for example 352.50 EGP) are shown before any money moves.

### US-07 – Pay a bill from the wallet
**Priority:** Must (FR-9)
**As a** customer, **I want to** pay a bill from my wallet, **so that** I do not queue at the biller's office.<br><br>
**Acceptance Criteria**
- **Given** a customer with enough available balance and a valid inquiry, **When** they confirm payment, **Then** the system runs the fraud checks, holds the total from the available balance, sends the request to the biller with a unique reference, and creates a payment in the life cycle.
- **Given** the biller confirms the payment, **When** the system receives the confirmation, **Then** the hold becomes a final charge, PayLink's fee income is credited, and the customer receives an SMS and a push notification.
- **Given** two payments from the same wallet arrive at the same moment and the balance covers only one, **When** both are processed, **Then** one succeeds, the other is Rejected, and the balance never goes negative.

### US-08 – Repeated request with the same idempotency key
**Priority:** Must (FR-10)
**As a** customer, **I want** a repeated request to have the effect of one request, **so that** I am never charged twice when my network is slow.<br><br>
**Acceptance Criteria**
- **Given** a payment request already processed with idempotency key K, **When** the same request with key K is sent again, **Then** the system returns the original result.
- **Given** the same payment sent twice with key K, **When** both requests are processed, **Then** exactly one payment and one charge exist.

### US-09 – Payment follows the life cycle, with holds and refunds
**Priority:** Must (FR-11, FR-12)
**As a** PayLink management stakeholder, **I want** every payment to follow only the allowed life-cycle transitions, with funds held before the biller is called, **so that** money is always handled correctly.<br><br>
**Acceptance Criteria**
- **Given** a payment in "Initiated", **When** the fraud checks pass and the wallet has enough funds, **Then** the payment moves to "FundsHeld"; **When** a fraud check fails or funds are insufficient, **Then** it moves to "Rejected".
- **Given** a payment in "FundsHeld", **When** the request is sent to the biller, **Then** it moves to "SentToBiller"; **When** the biller confirms, **Then** it moves to "Completed"; **When** the biller refuses, **Then** it moves to "Failed".
- **Given** a payment in "Failed" (for example AquaCo refused with an error code), **When** the hold is released to the wallet, **Then** the payment moves to "Refunded" and the customer receives an SMS with a clear reason.
- **Given** a payment in any state, **When** a transition outside the allowed list in section 2.5 is attempted, **Then** it is refused and the state is unchanged; **When** the payment is in "Completed", "Rejected" or "Refunded", **Then** it is final and cannot change.

### US-10 – Timeout becomes Unknown and is re-queried
**Priority:** Must (FR-13)
**As a** customer, **I want** a slow biller to leave my money safely held and my payment re-checked, **so that** I am not wrongly charged or refunded.<br><br>
**Acceptance Criteria**
- **Given** a payment in "SentToBiller" and a live biller, **When** the biller does not answer within the 10-second timeout (for example ElectroCo takes 12 seconds), **Then** the payment becomes "Unknown", the customer is told it is being processed, and the money stays held.
- **Given** a payment in "Unknown", **When** 1, 5 and 15 minutes have passed, **Then** the system re-queries the biller (up to 3 times) and, if all 3 re-queries get no answer, the payment waits for reconciliation.
- **Given** a payment in "Unknown", **When** the biller later confirms (callback, retry or settlement file), **Then** the payment becomes "Completed".
- **Given** a payment in "Unknown", **When** the biller later refuses or reconciliation finds no payment, **Then** the payment becomes "Failed" and the hold is released; **When** the biller has not answered, **Then** the payment is never refunded automatically.

### US-11 – Accept TopUpNet asynchronous callbacks and ignore duplicates
**Priority:** Must (FR-14)
**As a** customer, **I want** TopUpNet's late result to be applied exactly once, **so that** my mobile top-up is charged once.<br><br>
**Acceptance Criteria**
- **Given** TopUpNet replied "accepted" to a payment, **When** it later calls the callback URL with "success", **Then** the payment becomes "Completed".
- **Given** TopUpNet replied "accepted" to a payment, **When** it later calls the callback URL with "failed", **Then** the payment becomes "Failed" and the hold is released.
- **Given** a payment already completed by a "success" callback, **When** TopUpNet calls the callback again with "success", **Then** the payment completes only once, the second callback is ignored, and it is logged.

### US-12 – Support at least 3 billers with different formats
**Priority:** Must (FR-15)
**As a** PayLink management stakeholder, **I want** at least ElectroCo, AquaCo and TopUpNet supported through separate adapters, **so that** new billers can be added without changing existing modules.<br><br>
**Acceptance Criteria**
- **Given** the three mock billers (ElectroCo REST/JSON, AquaCo SOAP-style XML, TopUpNet asynchronous REST/JSON), **When** a payment is made to each, **Then** the payment is processed through that biller's own adapter in the Biller Integration module.
- **Given** a new biller must be added, **When** it is integrated, **Then** only a new integration and configuration are added and existing modules are unchanged.
- **Given** one biller is down, **When** a customer pays another biller, **Then** that payment is not affected.

### US-13 – Calculate fees, including the promotion period
**Priority:** Must (FR-16)
**As a** customer, **I want** the correct service fee shown for my payment, **so that** I know the exact total.<br><br>
**Acceptance Criteria**
- **Given** an electricity or water payment, **When** the fee is calculated, **Then** it is a fixed 2.50 EGP.
- **Given** a mobile top-up payment, **When** the fee is calculated, **Then** it is 1.5% of the amount with a minimum of 1 EGP.
- **Given** an internet payment, **When** the fee is calculated, **Then** it is 2 EGP up to 200 EGP and 4 EGP above 200 EGP.
- **Given** a promotion period (configured start and end dates) for one chosen biller, **When** a payment to that biller is made inside the period, **Then** the fee is 0; **When** it is made outside the period, **Then** the normal fee applies.

### US-14 – Agent pays on behalf of a customer and earns commission
**Priority:** Should (FR-17)
**As an** agent, **I want to** pay a bill on behalf of a customer, **so that** I earn commission.<br><br>
**Acceptance Criteria**
- **Given** an agent with a PayLink terminal, **When** they submit a payment on behalf of a customer, **Then** the payment is processed through the normal life cycle.
- **Given** an agent payment that completes, **When** the payment reaches "Completed", **Then** 40% of the service fee is credited to the agent's wallet and a ledger entry is recorded.
- **Given** an agent payment that fails or is rejected, **When** the payment ends, **Then** no commission is credited.

### US-15 – Reject payments above the single-payment or daily limit
**Priority:** Must (FR-18)
**As a** PayLink management stakeholder, **I want** payments above the limits rejected with a clear reason, **so that** exposure is controlled.<br><br>
**Acceptance Criteria**
- **Given** a payment below 5 EGP or above 10,000 EGP, **When** it is submitted, **Then** it is Rejected with a clear reason.
- **Given** a basic account (5,000 EGP per day) or a verified account (30,000 EGP per day), **When** a payment would take the day's total above the account's daily limit, **Then** it is Rejected with a clear reason and no money is held.

### US-16 – Block accounts that pay too fast (velocity rule)
**Priority:** Should (FR-19)
**As a** PayLink management stakeholder, **I want** accounts blocked after rapid payments, **so that** fraud is limited.<br><br>
**Acceptance Criteria**
- **Given** an account that has made 5 payments in 60 seconds, **When** it makes a sixth payment within those 60 seconds, **Then** the account is blocked for 10 minutes and the payment is Rejected.
- **Given** an account blocked by the velocity rule, **When** it tries to pay during the 10 minutes, **Then** the payment is Rejected.
- **Given** an account blocked by the velocity rule, **When** 10 minutes have passed, **Then** the account can pay again.

### US-17 – Support searches a payment by reference
**Priority:** Must (FR-20)
**As a** support employee, **I want to** search a payment by reference and see its full history, **so that** I can help customers.<br><br>
**Acceptance Criteria**
- **Given** an existing payment reference, **When** a support employee searches it, **Then** the payment is found and its full history of states and transitions is shown.
- **Given** a reference that does not exist, **When** a support employee searches it, **Then** the system reports that no payment was found.

### US-18 – Support blocks and unblocks accounts
**Priority:** Should (FR-21)
**As a** support employee, **I want to** block and unblock an account, **so that** I can stop suspicious activity.<br><br>
**Acceptance Criteria**
- **Given** an active account, **When** a support employee blocks it, **Then** the account is marked blocked and its payments are Rejected by the fraud checks.
- **Given** a blocked account, **When** a support employee unblocks it, **Then** the account can pay again.
- **Given** any block or unblock action, **When** it completes, **Then** an audit log record is written with who, when and why.

### US-19 – Customer receives SMS and push messages
**Priority:** Must (FR-22)
**As a** customer, **I want** an SMS and a push message on completion and on failure, **so that** I know the result of my payment.<br><br>
**Acceptance Criteria**
- **Given** a payment that reaches "Completed", **When** the result is final, **Then** the customer receives an SMS and a push notification.
- **Given** a payment that reaches "Failed", **When** the result is final, **Then** the customer receives an SMS and a push notification with a clear reason.
- **Given** the SMS provider is down when a payment completes, **When** the payment is processed, **Then** the payment still completes.

### US-20 – Retry failed notifications
**Priority:** Should (FR-23)
**As a** PayLink management stakeholder, **I want** failed SMS or email messages retried, **so that** customers are reached when possible.<br><br>
**Acceptance Criteria**
- **Given** an SMS or email that fails to send, **When** the failure occurs, **Then** the system retries it up to 3 times.
- **Given** a notification that still fails after 3 retries, **When** the last retry fails, **Then** it is marked "undelivered".

### US-21 – Edit fee and limit values without redeploying
**Priority:** Should (FR-24)
**As an** admin, **I want to** edit fee and limit values without redeploying, **so that** business rules can change quickly.<br><br>
**Acceptance Criteria**
- **Given** fee and limit values stored in configuration, **When** an admin changes a value (for example the daily limit or a fee), **Then** the new value is used by later payments without redeploying.
- **Given** a changed value, **When** the change is saved, **Then** an audit log record is written with who, when and why.

### US-22 – Audit log of money movements and admin actions
**Priority:** Must (FR-25)
**As an** auditor-minded PayLink manager, **I want** every money movement and admin action written to an audit log, **so that** everything can be traced.<br><br>
**Acceptance Criteria**
- **Given** any money movement (top-up, hold, charge, release, refund, fee, commission), **When** it happens, **Then** an audit record is written with who, when and why.
- **Given** any admin action, **When** it happens, **Then** an audit record is written with who, when and why.

### US-23 – Daily reconciliation report from a settlement file
**Priority:** Should (FR-26)
**As a** support employee, **I want** a daily reconciliation report from the biller's settlement file, **so that** differences are found and reviewed.<br><br>
**Acceptance Criteria**
- **Given** a settlement file from a biller and PayLink's own payment records, **When** the nightly reconciliation runs, **Then** a report is produced comparing the two.
- **Given** a settlement file that lists a payment PayLink has as "Failed", **When** the reconciliation runs, **Then** the difference is flagged in the report for support to review.
- **Given** a payment in "Unknown" with no matching payment in the settlement file, **When** the reconciliation runs, **Then** the payment moves to "Failed" so its hold can be released.

### US-24 – Customer requests a refund of a completed payment
**Priority:** Could (FR-27)
**As a** customer, **I want to** request a refund of a completed payment, **so that** I can get my money back in case of a problem.<br><br>
**Acceptance Criteria**
- **Given** a completed payment, **When** the customer requests a refund, **Then** the request is recorded for support to review.
- **Given** a refund request, **When** a support employee approves it, **Then** the money is returned to the customer's wallet through a ledger entry.
- **Given** a refund request, **When** it has not been approved, **Then** no money is returned.

### US-25 – Admin views daily totals
**Priority:** Could (FR-28)
**As an** admin, **I want to** view daily totals, **so that** I can follow the business.<br><br>
**Acceptance Criteria**
- **Given** a day with payments, **When** an admin opens the daily totals, **Then** they see the total payments, fees earned, commissions paid and failures per biller.
- **Given** a day with no payments, **When** an admin opens the daily totals, **Then** the totals are shown as zero.

## 4. Non-Functional Requirements

| ID | Quality | Measurable target | How it is measured | Priority |
|---|---|---|---|---|
| NFR-01 | Correctness | Zero double charges and zero negative balances in the concurrency and duplicate tests (hard cases 1, 4 and 6). | Automated concurrency and duplicate tests in CI; any double charge or negative balance fails the build. | Must |
| NFR-02 | Performance | 100 payments per second sustained for 1 minute against the mock billers. | Load test against the mock billers reporting the achieved rate over 60 seconds. | Should |
| NFR-03 | Resilience | A biller outage does not stop payments to other billers; a live biller that does not answer within 10 seconds leaves the payment as Unknown. | Test with one mock biller made to fail while payments to the other billers continue and succeed. | Must |
| NFR-04 | Modifiability | Adding a biller touches only the Biller Integration module and configuration (0 changes in other modules). The ElectroCo API v2 change touches only the ElectroCo integration. | Report lists the files changed; none belong to other modules. | Must |
| NFR-05 | Auditability | 100% of money movements have an audit record with who, when and why. | Test or query comparing every ledger entry with an audit record. | Must |
| NFR-06 | Testability | At least 70% line coverage on domain logic, measured in CI; one automated test for each of the 8 hard cases. | Coverage report produced by the pipeline on every push. | Must |
| NFR-07 | Precision | All money uses exact decimal types; 0 floating-point types in money calculations. | Code review and tests of fee and balance calculations with exact decimals. | Must |
| NFR-08 | Configurability | Business rule numbers (limits, fees, commission, velocity rule, timeouts, retries, promotion dates) are in configuration; 0 hard-coded in code. | Review plus a test that changes a value in configuration without changing code. | Should |

## 5. Ambiguities & Decisions Made

1. **Which payments count toward the daily limit?** The brief gives the limits (5,000 EGP basic, 30,000 EGP verified) but not which payments count. *Decision:* payments in FundsHeld, SentToBiller, Unknown and Completed count, because their money is held or spent. Rejected, Failed and Refunded do not. To be confirmed with the instructors.
2. **Daily vs. single-payment limits and fee rounding.** Where daily (5,000 EGP basic / 30,000 EGP verified) and single-payment limits (5–10,000 EGP) overlap, the stricter rule rejects with a clear reason. Internet fees are 2 EGP up to and including 200 EGP and 4 EGP above; the 1.5% fee uses exact decimals rounded to 2 places via a configurable rule (to be confirmed).
3. **Promotion window and velocity rule.** Configured promotion dates for a chosen biller set the fee (and 40% agent commission) to 0. For the velocity rule, the 6th payment attempt within 60 seconds is Rejected and blocks the account for 10 minutes.
4. **Re-query timing and TopUpNet timeout/callbacks.** The 1, 5 and 15 minute re-query intervals (up to 3 times) start when a payment becomes Unknown; if unanswered after the 3rd attempt, it stays Unknown until reconciliation. For TopUpNet, an "accepted" reply counts as an answer and keeps the payment in SentToBiller until the callback arrives; what happens if no callback ever arrives is not defined and is to be confirmed.
5. **Refund of a completed payment (FR-27) versus the life cycle.** The life cycle makes Completed final and only allows Failed to Refunded. *Decision:* FR-27 is Could priority; the life-cycle table is not changed. A support-approved refund is a separate request that returns money through ledger entries. To be confirmed with the instructors.
6. **Settlement file differences.** The brief says the difference is flagged for support but not corrected. *Decision:* a payment that PayLink has as Failed but the biller lists is only flagged in the report. Payments in Unknown are resolved by the Unknown rules in section 2.5.
7. **Notification retry timing.** The brief gives 3 retries but no delay between them. *Decision:* the delay is a configuration value; after the 3rd failed retry the message is marked undelivered.