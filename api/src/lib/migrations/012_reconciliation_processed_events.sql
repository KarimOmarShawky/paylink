-- FR-26 event flow: durable settlement-file intake + consumer dedupe.
-- Numbered 012 after 011_notification_dedupe_index.sql.
-- Run once after 001_user.sql and 010_audit_reconciliation.sql.

-- Written by the authenticated support/admin upload before the
-- SettlementFileReceived event is published. The consumer only trusts
-- events matching this row, so a forged Redis entry cannot invent an
-- uploader identity for the report or the audit log.
CREATE TABLE IF NOT EXISTS reconciliation_settlement_events (
    event_id UUID PRIMARY KEY,
    uploaded_by UUID NOT NULL REFERENCES users(id),
    uploaded_by_role TEXT NOT NULL
        CHECK (uploaded_by_role IN ('support', 'admin')),
    settlement JSONB NOT NULL,
    received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    published_at TIMESTAMPTZ
);

-- Written in the same transaction as the report and its audit row.
-- A redelivered event conflicts here and creates no second report.
CREATE TABLE IF NOT EXISTS reconciliation_processed_events (
    event_id UUID PRIMARY KEY,
    processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
