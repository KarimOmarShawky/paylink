# FR-19 velocity, FR-25 audit, FR-26 reconciliation, OpenAPI

Brief references: section 2.6 (velocity numbers), FR-19, FR-25,
FR-26, section 3.4 (at least 20 REST endpoints documented with
OpenAPI), hard case 7 (settlement file lists a payment PayLink has
as Failed).

## FR-19 velocity

More than 5 payments in 60 seconds from one account blocks the
account for 10 minutes. `VelocityService`
(`api/src/modules/fraud/velocity.service.ts`) is checked inside the
wallet-locked payment transaction, so concurrent payments are
counted one by one. The 6th payment inside the window is rejected
without holding money, `users.status/blocked_until/block_reason`
are set, and the existing blocked-account check rejects further
payments until the block expires. Rejected attempts do not count,
so they cannot extend the block. Numbers are config:
`PAYMENT_VELOCITY_MAX_PAYMENTS`, `PAYMENT_VELOCITY_WINDOW_SECONDS`,
`PAYMENT_VELOCITY_BLOCK_MINUTES`.

## FR-25 audit

`audit_log` (migration `010_audit_reconciliation.sql`) is
append-only. Every money movement wired so far writes its audit row
in the same transaction as its ledger entries, with actor, amount
and reason: `payment.held`, `payment.charged`,
`payment.released_refunded`, `payment.unknown`,
`payment.rejected`, `wallet.topup`, and the refund life cycle
`refund.requested` / `refund.approved` / `refund.rejected` (written
through the same `AuditWriter` into the same `audit_log` table;
migration `008` creates no second audit table). The
`payment.charged` row's metadata carries `agentId` and
`commissionAmount`, so the FR-17 commission credit is traceable from
the same row. Admin/system actions: `payment.resolved` (manual
Unknown resolution), `account.velocity_blocked`,
`reconciliation.report_created`.
Support/admin read it at `GET /audit-logs?entityReference=...`.

Not yet audited (wire the same `AuditWriter` when those modules are
touched): user upgrade/block/unblock, fee rule/promotion edits and
biller catalog edits.

## FR-26 reconciliation

`POST /reconciliation/reports` (support/admin) takes one parsed
settlement file (`settlementDate`, optional `billerCode`, entries
of reference + bill amount + paid/failed) and stores a report.
Differences flagged: `unknown_reference`,
`missing_from_settlement` (completed in PayLink, absent from the
file), `amount_mismatch`, `status_mismatch` (including settlement
paid vs PayLink refunded/failed/unknown), and
`duplicate_in_settlement`. Flagging only: reconciliation never
completes, fails or refunds a payment by itself; support reviews
the report (`GET /reconciliation/reports/:id`) and resolves
Unknown payments through the existing resolve endpoint. Parsing a
biller's raw CSV/XML settlement file stays with Biller
Integration; this endpoint takes the parsed entries.

## OpenAPI

`docs/openapi.yaml` documents the endpoints on main (including
biller catalog/inquiry/callback and notifications) plus `/refunds*`,
`/audit-logs` and `/reconciliation/reports*` added by the combined
PR. The brief requires OpenAPI documentation, not a Swagger UI, so
no UI or dependency is added.

## Migration order

`010` because 004 (biller catalog), 007 (notifications) and 009
(agent commission) are on main and 008 (refund requests) lands in
the same combined PR. Run all migrations before starting the API:
payment, top-up and refund transactions write audit rows and will
fail without the `audit_log` table.
