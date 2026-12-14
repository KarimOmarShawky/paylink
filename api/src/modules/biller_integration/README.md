# Biller Integration module (Person 2)

Hexagonal adapters for the external billers. Payment Processing talks to the
`BillerAdapter` interface only; nothing outside this folder knows ElectroCo /
AquaCo / TopUpNet wire formats (NFR-4, hard case 8).

| Biller | Protocol | Notes |
|---|---|---|
| ELECTROCO | REST/JSON, `/v2`, amounts in **piastres**, `x-signature` = HMAC-SHA256(body) | signs the exact bytes sent |
| AQUACO | SOAP-style XML | rejection (amount > bill) -> `failed` + provider error code |
| TOPUPNET | async REST/JSON | `accepted` => `pending` (NOT completed); final result arrives by callback |

## Use
```ts
import { createBillerAdapterFactory } from '../biller_integration';
const factory = createBillerAdapterFactory();            // reads env, see below
const result = await factory.getAdapter('ELECTROCO').pay({...});
```
`result.status`: `completed | failed | pending | unknown`.

## Timeouts (NFR-7)
Default 10 s (`BILLER_TIMEOUT_MS`). A silent biller on a **payment** throws
`BillerUnknownOutcomeError` (payment -> Unknown, hold stays, never auto-refund).
A silent biller on an **inquiry** throws `BillerTimeoutError` (safe to retry).

## Environment (all optional, defaults target local mocks)
`ELECTROCO_BASE_URL`, `ELECTROCO_HMAC_SECRET`, `AQUACO_BASE_URL`,
`AQUACO_SOAP_ACTION`, `TOPUPNET_BASE_URL`, `TOPUPNET_CALLBACK_URL`, `BILLER_TIMEOUT_MS`.
Read in `integration.config.ts` (not `lib/config/env.ts`) so the shared file is untouched.

## Adding a biller
1. `adapters/<name>.adapter.ts` implementing `BillerAdapter`.
2. Add its code to `BillerIntegrationCode`.
3. Register it in `index.ts`.

## Assumptions to verify against the mock servers
Endpoint paths, JSON field names, SOAP envelope/tags and the HMAC canonical string
are agreed assumptions until the mocks exist. Change them in the adapter only.

The TopUpNet callback payload type (`TopUpNetCallback`) lives here; the callback
HTTP endpoint and the state transition belong to Payment Processing.
