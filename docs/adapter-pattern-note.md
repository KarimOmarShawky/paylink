# Design Pattern Note: Adapter Pattern (PayLink Biller Integration)

## 1. Problem
Each biller integrated into PayLink exposes a different protocol, payload structure, and execution behavior:
- **ElectroCo (REST/JSON v2):** Uses amounts in piastres (`amount_piastres`) and requires an HMAC-SHA256 request signature (`x-signature`).
- **AquaCo (SOAP/XML):** Communicates over SOAP-style XML, introduces response latency, and rejects payments exceeding the bill amount (`AQ-102`).
- **TopUpNet (Async REST):** Returns an initial `accepted` acknowledgment and delivers the final result asynchronously via callback.

If core payment or inquiry services interacted directly with each provider's format and rules, business logic would become cluttered with provider-specific branching, making the system harder to test, maintain, and extend.

## 2. Why the Adapter Pattern
The **Adapter Pattern** provides a unified internal contract (`BillerAdapter` with `inquire`, `pay`, and `queryStatus`) while encapsulating provider-specific serialization, currency conversion, signature generation, XML parsing, and status mapping inside each adapter. Combined with `BillerAdapterRegistry` and the adapter factory, adding a new biller can be isolated without altering core payment workflows.

## 3. Before / Coupling Issue
Without isolating protocol details behind a common adapter interface, inquiry and payment execution paths would need direct knowledge of each biller's wire format (JSON with piastres and HMAC headers for ElectroCo, XML envelopes for AquaCo, and async `accepted` handling for TopUpNet), tightly coupling domain logic to external APIs.

## 4. AI Prompt Used
> "Design a unified `BillerAdapter` interface and separate adapters for ElectroCo (REST JSON v2 with HMAC-SHA256 and piastres), AquaCo (SOAP XML), and TopUpNet (async REST with callback), plus a registry/factory, keeping protocol details isolated from payment/inquiry services."

## 5. Review, Critique, and Adjustments
- The initial structural outline for the adapter interface and provider implementations was helpful, but I reviewed and enforced strict decimal-to-piastres and piastres-to-EGP conversions (`egpToPiastres` / `piastresToEgp`) to avoid floating-point precision issues.
- I ensured that payment timeouts surface as `BillerUnknownOutcomeError` rather than being treated as a definitive `failed` outcome, keeping uncertain payments safe for reconciliation and status queries.
- I verified HMAC signature validation on the mock server and added test coverage for signature and adapter behavior.

## 6. Relevant Files in the Repository
- `api/src/modules/biller_integration/integration.types.ts`
- `api/src/modules/biller_integration/adapters/electroco.adapter.ts`
- `api/src/modules/biller_integration/adapters/aquaco.adapter.ts`
- `api/src/modules/biller_integration/adapters/topupnet.adapter.ts`
- `api/src/modules/biller_integration/biller-adapter.registry.ts`
- `api/src/modules/biller_integration/integration.config.ts`
- `mocks/server.js`
- `api/src/modules/biller_integration/biller-integration.spec.ts`