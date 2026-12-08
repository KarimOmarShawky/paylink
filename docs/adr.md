# Architecture Decision Records (ADRs)

## ADR-001 — Architecture Style
- Decision: Layered Modular Monolith with separate asynchronous workers.
- Alternative A: Full microservices from day one.
- Alternative B: Unstructured monolith.
- Trade-off: Modular Monolith reduces distributed complexity while keeping clear module boundaries. It requires code reviews and dependency rules to prevent modules from becoming mixed.

## ADR-002 — Module Communication
- Decision: Use direct calls for the main payment flow and Redis Streams for asynchronous communication.
- Alternative A: Use direct calls for all communication.
- Alternative B: Use events for all communication.
- Trade-off: Direct calls make the payment process easier to follow, while Redis Streams supports asynchronous tasks. Both communication styles require clear rules to avoid confusion.

## ADR-003 — Data Ownership
- Decision: Each module owns and manages its own data.
- Alternative A: One shared database where all modules can directly modify all tables.
- Alternative B: Separate databases for every module.
- Trade-off: Module ownership reduces unwanted dependencies and protects data consistency. Using one database is simpler, but modules must access other modules' data through their public interfaces.

## ADR-004 — Recovering Reconciliation Results
- Decision: Save reconciliation results before publishing events, then retry publishing if needed.
- Alternative A: Publish results without saving them.
- Alternative B: Save results and retry failed publishing.
- Trade-off: Saving results helps recover from application failures and prevents losing reconciliation results. However, it requires extra storage and retry handling.
