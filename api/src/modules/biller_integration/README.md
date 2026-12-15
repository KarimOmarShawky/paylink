# Biller Integration module (Person 2)

Hexagonal adapters for the external billers. Payment Processing talks to the
`BillerAdapter` interface only; nothing outside this folder knows ElectroCo /
AquaCo / TopUpNet wire formats (NFR-4, hard case 8).

| Biller | Protocol | Notes |
|---|---|---|
| ELECTROCO | REST/JSON, `/v2`, amounts in **piastres**, `x-signature` = HMAC-SHA256(body) | signs the exact bytes sent |
| AQUACO | SOAP-style XML | rejection (amount > bill) -> `failed` + provider error code |
| TOPUPNET | async REST/JSON | `accepted` => `pending` (NOT completed); final result arrives by callback |

The mock servers implementing these contracts live in `/mocks` and run from
the root `docker-compose.yml` (`electroco-mock:4001`, `aquaco-mock:4002`,
`topupnet-mock:4003`). Migration `004_biller_catalog.sql` seeds the three
billers, their services (`electricity` / `water` / `mobile_topup`, matching
the fee rules in `006_fee.sql`) and their input fields.

## Bill inquiry (FR-8)

`POST /billers/inquiry` (authenticated), wired in `biller/biller.routes.ts`:

```json
{ "billerCode": "ELECTROCO", "serviceType": "electricity", "accountReference": "12345" }
```

returns `{ billReference, amount, feeAmount, totalAmount, currency, ... }` —
amount + fee + total before paying. The fee is quoted by the real Fees
module, so promotions apply. Mobile top-up also accepts `"amount"`, the
top-up value the customer chose. Inquiry is read-only: no hold, no payment.

## TopUpNet callback (FR-14, hard case 6)

`POST /billers/topupnet/callback`, no user auth. TopUpNet sends
`{ callback_id, transaction_id, status: "success" | "failed" }` where
`transaction_id` is the PayLink payment reference, plus the
`x-callback-secret` header when `TOPUPNET_CALLBACK_SECRET` is configured
(docker-compose sets it; unset means local-dev accept-and-log).

Duplicates are safe at two levels: the `biller_callbacks` table
(`UNIQUE(provider, callback_id)`) lets exactly one delivery claim and settle,
later copies return `200 { ignored: true, duplicate: true }` and are logged;
and settling itself goes through `PaymentsService.resolveUnknown`, which is
idempotent on final states, so even a fresh `callback_id` after completion
moves no money. A duplicate arriving while the first is still settling gets
`409` so the provider retries instead of the callback being lost.

## Paying through the real adapters (executor wiring)

`createDefaultBillerExecutor()` / `createDefaultBillerStatusQuery()` in
`index.ts` match the `BillerExecutor` / `BillerStatusQuery` ports in
`payments.ports.ts` exactly. They never throw: `pending` (TopUpNet
accepted), timeouts and any adapter failure map to `'unknown'` so the money
stays held until the callback, a re-query (1/5/15 min) or reconciliation
settles it.

This PR deliberately does **not** edit `payments/payments.routes.ts` (other
open PRs own that file). Whoever merges should pass the executor there —
two import lines and two constructor arguments, replacing the simulated
defaults:

```ts
import {
  createDefaultBillerExecutor,
  createDefaultBillerStatusQuery,
} from '../biller_integration';

const paymentsService = new PaymentsService(
  paymentsRepository,
  walletRepository,
  ledgerRepository,
  database,
  feeCalculator,
  createDefaultBillerExecutor(),      // was: simulatedBiller default
  createDefaultBillerStatusQuery(),   // was: simulatedBillerStatusQuery default
);
```

Until that wiring lands, payments still run against the simulation, while
inquiry and the callback already use the real adapters/mocks. Note the
payment row stores no separate meter/account number, so the executor sends
`bill_reference` as both the bill reference and the account number; use the
`billReference` returned by inquiry as the payment's `billReference`.

## Timeouts (NFR-7)
Default 10 s (`BILLER_TIMEOUT_MS`). A silent biller on a **payment** throws
`BillerUnknownOutcomeError` (payment -> Unknown, hold stays, never auto-refund).
A silent biller on an **inquiry** throws `BillerTimeoutError` (safe to retry).
The executor converts both to the `'unknown'` outcome for Payment Processing.

## Environment (all optional, defaults target local mocks)
`ELECTROCO_BASE_URL`, `ELECTROCO_HMAC_SECRET`, `AQUACO_BASE_URL`,
`AQUACO_SOAP_ACTION`, `TOPUPNET_BASE_URL`, `TOPUPNET_CALLBACK_URL`,
`TOPUPNET_CALLBACK_SECRET`, `BILLER_TIMEOUT_MS`.
Read in `integration.config.ts` (not `lib/config/env.ts`) so the shared file is untouched.
docker-compose sets all of them for the `app` service.

## Adding a biller
1. `adapters/<name>.adapter.ts` implementing `BillerAdapter`
   (`inquire`, `pay`, `queryStatus`).
2. Add its code to `BillerIntegrationCode`.
3. Register it in `index.ts` and seed its catalog rows.

## Contract assumptions
Endpoint paths, JSON field names, SOAP envelope/tags and the HMAC canonical
string are the contract the `/mocks` servers implement. If a real provider
differs, change the adapter only — nothing else knows the wire format.
