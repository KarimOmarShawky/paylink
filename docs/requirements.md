# PayLink Requirements Pack (Phase 1)

## 1. Problem Summary

PayLink is an Egyptian company, similar to Fawry or Vodafone Cash, whose customers pay monthly utility bills (electricity, water, mobile, internet) from a digital wallet. They pay through a mobile app or through agents, who are small shops with a PayLink terminal. PayLink earns money from a service fee on each payment and pays commission to agents. Because it holds customers' money, a double charge, or a charge for a payment the biller never received, would cost it trust and money and could attract regulators. Management wants a new backend that is correct with money, easy to extend with new billers, and ready for the busiest day of the month.

The system is organised into **six core modules**: Accounts and Wallet, Biller Catalog, Payment Processing, Biller Integration, Fees and Commissions, and Notifications. Two extra modules are Fraud Checks and Reconciliation. Every balance is computed from ledger entries rather than overwritten, and all money uses exact decimal types. Business rules such as limits, fees, commission, velocity and timeouts are fixed values that must live in configuration, not in code.

A payment follows a **fixed flow**: login and limit check, bill inquiry, fee and total, fraud checks, hold of funds, call to the biller, confirmation, receipt, and nightly reconciliation against the biller's settlement file. Each payment is always in exactly one of eight states: Initiated, FundsHeld, SentToBiller, Completed, Failed, Unknown and Refunded, plus Rejected for payments stopped at the start. Completed, Rejected and Refunded are final. A payment in Unknown (no biller answer within the timeout) is never refunded automatically. Money returns only when the system is sure the biller did not receive it.

PayLink integrates with four mock billers, each with different behaviour:

ElectroCo (electricity): REST/JSON, fast, confirms immediately.
AquaCo (water): SOAP-style XML, slower (2 to 4 seconds), with its own field names and error codes, and rejects payments above the bill amount.
TopUpNet (mobile top-up): REST/JSON, asynchronous; it replies "accepted" and calls back minutes later with success or failure.
NetCo (internet): daily batch CSV files with no live inquiry. It is optional.

The system must also handle eight hard cases: duplicate requests, slow billers, biller refusals, concurrent payments on one wallet, SMS provider outage, duplicate callbacks, settlement mismatches, and adding a new biller without touching existing modules.

## 2. Stakeholders

| Stakeholder | Role / interest |
|---|---|
| Customers | Registers, tops up the wallet, runs bill inquiries, pays bills, views balance and history,and receive notifications, and may request a refund of a completed payment. |
| Agents | Pay bills on behalf of customers at their terminals and earn 40% of the service fee as commission. |
| Billers(ElectroCo, AquaCo, TopUpNet, NetCo) | Issue bills and receive payments. They provide inquiry, payment, callback and settlement-file interfaces. ElectroCo also drives the v2 change. |
| PayLink management | Commissions the new backend. They need correctness with money, easy extension with new billers, and readiness for peak load. |
| Admin | Adds, edits and disables billers and services, edits fee and limit values without redeploying, and views daily totals. |
| Support employees | Search a payment by reference and see its full history, block and unblock accounts, review reconciliation differences, and approve refund requests. |
| Regulators | External authority concerned with how PayLink handles customers' money. |
| SMS providers | External service that delivers SMS messages. Its outage must not stop payments. |

## 3. Functional Requirements – 25 User Stories

## US-01: Register an account (FR-1) · Must
As a customer, I want to register, so that I can use PayLink with a wallet.<br><br>
**Acceptance Criteria**
- Given I am not registered, when I submit valid registration details, then an account and an empty wallet are created and my verification level is "basic".

## US-02: Upgrade to verified level (FR-2) · Should
As a customer, I want to be upgraded to verified, so that my limits are raised.<br><br>
**Acceptance Criteria**
- Given my account is basic, when my account is upgraded to verified, then my daily limit changes from 5,000 EGP to 30,000 EGP.
- Given my account is verified, when I make payments, then the verified limit from configuration is applied.

## US-03: View wallet balance and history (FR-3) · Must
As a customer, I want to see my available balance, held balance and transaction history, so that I know where my money is.<br><br>
**Acceptance Criteria**
- Given I have a wallet with a hold in place, when I open my wallet, then I see the available balance and the held balance separately.
- Given I have past transactions, when I request my history, then every transaction is listed with date, amount and type.

## US-04: Top up the wallet (FR-4) · Must
As a customer, I want to top up my wallet by simulated card or agent cash, so that I have funds to pay bills.<br><br>
**Acceptance Criteria**
- Given I am a registered customer, when I top up 500 EGP by simulated card, then my available balance increases by 500 EGP.
- Given I top up through an agent's cash, when the top-up is confirmed, then my available balance increases by the amount.
- Given the top-up fails, when the failure is reported, then my balance is unchanged and I see the reason.

## US-05: Compute balances from the ledger (FR-5) · Must
As an admin, I want every balance change recorded as a ledger entry, so that balances are always traceable and correct.<br><br>
**Acceptance Criteria**
- Given any balance change occurs (top-up, hold, charge, release, refund, fee, commission), when it is processed, then a ledger entry is created for it.
- Given a wallet has ledger entries, when its balance is requested, then it equals the sum of those entries.
- Given any code path, when a balance change is attempted, then the balance is never overwritten directly.

## US-06: Manage billers and services (FR-6) · Must
As an admin, I want to add, edit and disable billers and services, so that the catalog stays current.<br><br>
**Acceptance Criteria**
- Given I am an admin, when I add a biller with its service, then it appears in the catalog.
- Given a biller exists, when I edit its details, then the changes are saved.
- Given a biller is disabled, when a customer lists billers or tries to pay it, then the biller is not offered and payments to it are refused.

## US-07: Browse billers and inquire about a bill (FR-7, FR-8) · Must
As a customer, I want to see the billers, the input fields each requires, and the amount, fee and total for my bill, so that I know the cost before paying.<br><br>
**Acceptance Criteria**
- Given active billers exist, when I list billers, then I see each biller with its required input fields (for example meter number or phone number) and its minimum and maximum amounts.
- Given I choose ElectroCo and enter a valid meter number, when I run a bill inquiry, then I see the bill amount, the service fee and the total (for example 350.00 + 2.50 = 352.50 EGP).
- Given the biller cannot return a bill, when I run an inquiry, then I see a clear error and no payment is created.

## US-08: Pay a bill with funds held first (FR-9, FR-12) · Must
As a customer, I want to pay a bill from my wallet with my money held before the biller is called, so that I am never charged for a payment that did not happen.<br><br>
**Acceptance Criteria**
- Given my available balance covers the total, when I pay, then the total moves from available to held before the biller is called.
- Given the biller confirms, when the payment completes, then the hold becomes a final charge and PayLink's fee income is credited.
- Given the biller refuses (for example an AquaCo error code), when the payment becomes Failed, then the hold is released to my wallet, the payment becomes Refunded, and I receive an SMS with a clear reason.
- Given two payments arrive at the same moment and the balance covers only one, when both are processed, then one succeeds, the other is Rejected, and the balance is never negative.

## US-09: Idempotent payment requests (FR-10) · Must
As a customer, I want a repeated request to have the effect of one request, so that a slow network never charges me twice.<br><br>
**Acceptance Criteria**
- Given I sent a payment with idempotency key K, when the same key K is sent again, then the original result is returned.
- Given the same key is sent twice, when both are processed, then exactly one charge exists in the ledger.

## US-10: Enforce the payment life cycle (FR-11) · Must
As a support employee, I want each payment to be in exactly one state and only follow the allowed transitions, so that its status can be trusted.<br><br>
**Acceptance Criteria**
- Given a payment is Initiated, when fraud checks pass and funds are sufficient, then it moves to FundsHeld; otherwise it moves to Rejected.
- Given a payment is in any state, when a transition outside the table in section 2.5 is attempted, then it is refused and the state is unchanged.
- Given a payment is Completed, Rejected or Refunded, when any further transition is attempted, then it is refused.

## US-11: Resolve timed-out and asynchronous payments (FR-13, FR-14) · Must
As a customer, I want a slow or asynchronous payment to be handled safely, so that I am neither double charged nor refunded too early.<br><br>
**Acceptance Criteria**
- Given ElectroCo does not answer within 10 seconds (for example after 12 seconds), when the timeout occurs, then the payment becomes Unknown, I am told it is being processed, and my money stays held.
- Given a payment is Unknown, when it is re-queried after 1, 5 and 15 minutes, then it becomes Completed if the biller confirms or Failed if the biller refuses.
- Given a payment is still Unknown after the 3 re-queries, when no answer has arrived, then it waits for reconciliation and is not refunded automatically.
- Given TopUpNet replied "accepted", when its callback reports success or failed, then the payment moves to Completed or Failed accordingly.
- Given the callback "success" has already been processed, when TopUpNet sends it a second time, then the payment completes only once and the duplicate is ignored and logged.

## US-12: Support multiple billers with different formats (FR-15) · Must
As PayLink management, I want at least ElectroCo, AquaCo and TopUpNet supported, so that customers can pay different kinds of bills.<br><br>
**Acceptance Criteria**
- Given the mock billers run, when I pay through each of ElectroCo (REST/JSON), AquaCo (SOAP-style XML) and TopUpNet (asynchronous REST/JSON), then each payment is processed in its own format.
- Given a new biller must be added, when it is added, then only a new integration and configuration are added and existing modules are unchanged.
- Given NetCo batch is implemented (optional), when the daily file is uploaded, then the result file from the next morning updates the payments.

## US-13: Calculate fees (FR-16) · Must
As PayLink management, I want fees calculated by the configured rules, so that revenue is correct.<br><br>
**Acceptance Criteria**
- Given an electricity or water bill, when the fee is calculated, then it is a fixed 2.50 EGP.
- Given a mobile top-up, when the fee is calculated, then it is 1.5% of the amount with a minimum of 1 EGP.
- Given an internet bill, when the amount is 200 EGP or less, then the fee is 2 EGP; when it is above 200 EGP, then the fee is 4 EGP.
- Given a promotion period is configured for one biller, when a payment to that biller is made within its start and end dates, then the fee is 0; outside those dates, the normal fee applies.

## US-14: Agent pays on behalf of a customer (FR-17) · Should
As an agent, I want to pay a bill on behalf of a customer and earn commission, so that my work is rewarded.<br><br>
**Acceptance Criteria**
- Given an agent pays on behalf of a customer, when the payment completes, then 40% of the service fee is credited to the agent's wallet.
- Given an agent-assisted payment fails, when it is Failed, then no commission is credited.

## US-15: Reject payments above limits (FR-18) · Must
As PayLink management, I want payments above the limits rejected, so that exposure is controlled.<br><br>
**Acceptance Criteria**
- Given a payment below 5 EGP or above 10,000 EGP, when I submit it, then it is Rejected with a clear reason.
- Given a basic account has paid 4,900 EGP today, when it submits a 200 EGP payment, then it is Rejected for the daily limit of 5,000 EGP, with a clear reason.
- Given a verified account, when its daily total would exceed 30,000 EGP, then the payment is Rejected with a clear reason.

## US-16: Velocity rule (FR-19) · Should
As PayLink management, I want accounts with too many payments in a short time blocked, so that fraud is limited.<br><br>
**Acceptance Criteria**
- Given an account makes more than 5 payments in 60 seconds, when the sixth payment arrives, then it is Rejected and the account is blocked for 10 minutes.
- Given the account is blocked, when 10 minutes have passed, then it can pay again.

## US-17: Search a payment and see its history (FR-20) · Must
As a support employee, I want to search a payment by reference and see its full history, so that I can resolve customer issues.<br><br>
**Acceptance Criteria**
- Given a payment exists, when I search by its reference, then I see the payment with all its state changes in order.
- Given no payment has the reference, when I search, then I see a "not found" result.

## US-18: Block and unblock an account (FR-21) · Should
As a support employee, I want to block and unblock accounts, so that I can stop suspicious activity.<br><br>
**Acceptance Criteria**
- Given an account is active, when I block it, then its payments are Rejected.
- Given an account is blocked, when I unblock it, then it can pay again.

## US-19: Notify on completion and failure (FR-22) · Must
As a customer, I want an SMS and a push message when a payment completes or fails, so that I know the result.<br><br>
**Acceptance Criteria**
- Given my payment completes, when the notification is sent, then I receive an SMS and a push message.
- Given my payment fails, when the notification is sent, then I receive an SMS with a clear reason and a push message.
- Given the SMS provider is down when a payment completes, when the SMS fails, then the payment still completes.

## US-20: Retry failed notifications (FR-23) · Should
As PayLink management, I want failed notifications retried, so that customers are informed whenever possible.<br><br>
**Acceptance Criteria**
- Given an SMS or email fails, when it is sent, then it is retried up to 3 times.
- Given all 3 retries fail, when the last one fails, then the message is marked undelivered.

## US-21: Change fees and limits without redeploying (FR-24) · Should
As an admin, I want to edit fee and limit values, so that business changes need no release.<br><br>
**Acceptance Criteria**
- Given I am an admin, when I change a fee or limit value, then it is applied to new payments without redeploying.
- Given an invalid value is submitted, when I save it, then it is refused and the old value stays.

## US-22: Audit log (FR-25) · Must
As an auditor-minded admin, I want every money movement and admin action logged, so that the system is accountable.<br><br>
**Acceptance Criteria**
- Given any money movement occurs, when it is processed, then an audit record is written with who, when and why.
- Given an admin changes a biller, fee or limit, when the change is saved, then an audit record is written.

## US-23: Daily reconciliation report (FR-26) · Should
As a support employee, I want a daily comparison with the biller's settlement file, so that differences are found.<br><br>
**Acceptance Criteria**
- Given a settlement file arrives, when reconciliation runs, then each listed payment is compared with PayLink's records.
- Given the file lists a payment that PayLink has as Failed, when reconciliation runs, then the difference is flagged in the report for support to review.
- Given a payment is Unknown and the biller has no record of it, when reconciliation runs, then the payment becomes Failed.

## US-24: Request a refund of a completed payment (FR-27) · Could
As a customer, I want to request a refund of a completed payment, so that mistakes can be corrected.<br><br>
**Acceptance Criteria**
- Given I have a completed payment, when I request a refund, then the request is recorded as pending for support.
- Given support approves the request, when it is approved, then the money is returned to my wallet through ledger entries.
- Given support rejects the request, when it is rejected, then my wallet is unchanged and I see the reason.

## US-25: View daily totals (FR-28) · Could
As an admin, I want daily totals, so that I can see the business and spot problems.<br><br>
**Acceptance Criteria**
- Given payments were processed today, when I open the daily totals, then I see the total payments, fees earned and commissions paid.
- Given some payments failed, when I open the daily totals, then I see the failures per biller.

## 4. Non-Functional Requirements

| ID | Quality | Measurable target | How it is measured | Priority |
|---|---|---|---|---|
| **NFR-1** | Correctness | Zero double charges and zero negative balances in the concurrency and duplicate tests | Automated tests for hard cases 1 (duplicate request) and 4 (simultaneous payments). After each test, a ledger check shows exactly one charge per idempotency key and no wallet balance below 0. | Must |
| **NFR-2** | Performance | 100 payments per second sustained for 1 minute (6,000 payments) against the mock billers | Load test run against the mock billers. The report shows payments per second for each second of the 60-second run. | Must |
| **NFR-3** | Resilience | A biller outage does not stop payments to other billers | Test where one mock biller is made to fail or time out while payments to the other billers run. All payments to the other billers still reach their normal final state. | Must |
| **NFR-4** | Modifiability | Adding a biller touches only the Biller Integration module and configuration | Hard case 8 and the ElectroCo v2 change. The list of changed files (git diff) contains only files of that module and configuration files. | Must |
| **NFR-5** | Auditability | 100% of money movements have their own independent audit record containing who, when and why | Test that compares the number of money movements with the number of audit records (they must be equal), checks that each movement is linked to its own audit record and that no record is shared between movements, and checks that who, when and why are filled in on every record. | Must |
| **NFR-6** | Testability | At least 70% line coverage on domain logic | Coverage report produced by the CI pipeline on every push. | Must |
| **NFR-7** | Biller timeout | A live biller that does not answer within 10 seconds makes the payment (Unknown), with the money still held | Hard case 2: the mock ElectroCo answers after 12 seconds. The test checks the state is (Unknown), the hold is unchanged and the customer is told it is being processed. | Must |
| **NFR-8** | Money accuracy | All money uses exact decimal types, never floating point | Tests of fee and commission calculations with exact expected amounts (for example 40% of 2.50 EGP is 1.00 EGP), plus a code review check that no money field is a floating-point type. | Must |
| **NFR-9** | Configurability | Limits, fees, commission, velocity, timeout and retry values live in configuration, not in code | Test that changes a configured value (for example the daily limit) and shows the new behaviour with no code change. | Must |


## 5. Ambiguities & Decisions Made

1. **NFR priorities are not given.** Section 3.3 lists the targets but not Must/Should/Could.
   * **Decision:** The six section 3.3 targets are `Must`, because the brief calls them the expected ones and requires tests or reports to show the number. NFR-7 to NFR-9 are `Must` because section 2.6 fixes these values and requires them in configuration, and the hard cases test them.
2. **Two measurement terms are not defined:** "domain logic" (70% coverage) and what counts as a payment in the 100-per-second target.
   * **Decision:** Domain logic means the business rules inside the modules (payment life cycle, fees and commission, fraud rules, wallet and ledger), and the coverage report lists the folders counted. For the load test, payments are sent against the mock billers, and the report states which billers and mix were used.
3. **Unknown payments: when the re-queries start, and what happens if no settlement file arrives.** The brief gives "after 1, 5 and 15 minutes" and says an `Unknown` payment is never refunded automatically, but it does not say what the delays are counted from, or what happens if reconciliation never receives a file.
   * **Decision:** The delays are counted from the moment the payment became `Unknown`. If no file arrives, the payment stays `Unknown` with the money held, is not refunded automatically, and stays visible to support through payment search (FR-20).
4. **TopUpNet and the 10-second timeout.** The timeout is given for live billers, and the life cycle allows `Unknown` only after "no answer within the timeout". TopUpNet answers "accepted" first and calls back minutes later.
   * **Decision (provisional):** The 10-second timeout applies to the "accepted" reply. After that, the payment stays `SentToBiller` until the callback arrives or reconciliation resolves it. Confirm with the instructors.
5. **Refund of a Completed payment (FR-27).** The life cycle allows `Refunded` only from `Failed`, and `Completed` is final.
   * **Decision:** A customer refund request is kept as a separate request for support to approve, and the money is returned through ledger entries. The payment states in section 2.5 are not changed. FR-27 is `Could`, so it can be dropped if time is short.
6. **Details of the limit and fraud rules.** The brief does not define a "day" for the daily limit, which payments count toward it, which payment is stopped by the velocity rule, or whether the limits apply to the bill amount or the total with fee.
   * **Decision (team assumptions to confirm with the instructors):** A day is a calendar day in Egypt time, and the daily total counts payments that are not `Rejected`, `Failed` or `Refunded`. The sixth payment within 60 seconds is `Rejected` and the account is blocked for 10 minutes. The minimum, maximum and daily limits apply to the bill amount only, not the fee.
7. **Rounding of percentage amounts.** The 1.5% top-up fee and the 40% commission can produce fractions of a piaster, and the brief gives no rounding mode.
   * **Decision:** Exact decimals rounded to 2 decimal places (half up), with the 1 EGP minimum applied to the top-up fee. This is a team assumption.
8. **Push and email delivery.** The brief requires SMS and push messages (FR-22) and names only the SMS provider. The 3-retry rule is written for SMS and email only.
   * **Decision:** Push and email are handled inside the Notifications module. The 3-retry rule is applied to SMS and email, as written, and push is not covered by it.