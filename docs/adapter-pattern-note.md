# Design Pattern Note: Adapter Pattern (PayLink Biller Integration)

## 1. Problem

Each biller integrated into PayLink exposes a different protocol, payload
structure, and execution behavior:

- **ElectroCo (REST/JSON v2):** amounts are sent in piastres
  (`amount_piastres`) and every request carries an HMAC-SHA256
  `x-signature` over the exact JSON body. This is the Phase 2 change in
  brief section 2.4.
- **AquaCo (SOAP/XML):** communicates over SOAP-style XML, is slower, and
  rejects payments above the bill amount (`AQ-102`).
- **TopUpNet (async REST):** returns an initial `accepted`
  acknowledgment and delivers the final result later through
  `POST /billers/topupnet/callback`.

If payment and inquiry services spoke each provider's wire format
directly, provider-specific branching would leak into the money flow and
make timeouts, refusals, and duplicate callbacks harder to reason about.

## 2. Why the Adapter Pattern

The **Adapter Pattern** provides one internal contract (`BillerAdapter`
with `inquire`, `pay`, and `queryStatus`) while each adapter owns its
provider's serialization, currency conversion, signing, XML parsing, and
status mapping. `BillerAdapterRegistry` and the adapter factory resolve
the adapter by biller code, so inquiry and payment execution depend on
the contract, not on ElectroCo/AquaCo/TopUpNet classes.

The important safety rule is that an uncertain payment outcome is not a
failure: a silent biller after a payment request surfaces as
`BillerUnknownOutcomeError`, so funds stay held for re-query or
reconciliation instead of being released on a guess.

## 3. Coupling before the pattern

Without this boundary, inquiry and payment paths would need direct
knowledge of piastres and HMAC headers for ElectroCo, XML envelopes for
AquaCo, and `accepted`-then-callback handling for TopUpNet. Adding or
changing a biller would then touch core payment workflows instead of the
biller integration module and catalog/configuration.

## 4. AI prompt used

> "Design a unified `BillerAdapter` interface and separate adapters for
> ElectroCo (REST JSON v2 with HMAC-SHA256 and piastres), AquaCo (SOAP
> XML), and TopUpNet (async REST with callback), plus a
> registry/factory, keeping protocol details isolated from
> payment/inquiry services."

## 5. Review, critique, and corrections

- Exact decimal-to-piastres and piastres-to-EGP conversion is enforced
  with integer/string helpers, not floating-point arithmetic.
- Payment timeouts map to `BillerUnknownOutcomeError`; inquiry timeouts
  remain retriable because no money has moved.
- Signing belongs to **ElectroCo v2 only** in the brief. The signature
  rejection test therefore targets the ElectroCo adapter and mock, not
  TopUpNet.
- The first version of this PR accidentally truncated `mocks/server.js`
  (TopUpNet status, handlers, HTTP server creation, `listen`, and
  exports were deleted) and added an unsigned ElectroCo v1 surface. The
  correction removes v1, restores the v2-only mock from `main`, and adds
  a startup/HTTP regression test that spawns each mock biller and calls
  its health and provider endpoints.
- The adapters, registry, factory, executor wiring, and mock billers
  already exist on `main`; this PR's remaining value is the corrected
  biller OpenAPI document, this pattern note, prompt-log entries, and the
  additional signature/startup tests. It does not claim to introduce the
  adapters again.

## 6. Relevant files in the repository

- `api/src/modules/biller_integration/integration.types.ts`
- `api/src/modules/biller_integration/adapters/electroco.adapter.ts`
- `api/src/modules/biller_integration/adapters/aquaco.adapter.ts`
- `api/src/modules/biller_integration/adapters/topupnet.adapter.ts`
- `api/src/modules/biller_integration/biller-adapter.registry.ts`
- `api/src/modules/biller_integration/biller-adapter.factory.ts`
- `api/src/modules/biller_integration/biller-executor.ts`
- `api/src/modules/biller_integration/integration.config.ts`
- `api/src/modules/biller_integration/biller-integration.spec.ts`
- `api/src/modules/biller_integration/mock-server.spec.ts`
- `mocks/server.js`
- `docs/openapi-billers.yaml`
