-- FR-25 audit log + FR-26 reconciliation reports.
-- Numbered 010 on purpose: 004 is the Biller Catalog (PR #36),
-- 007 Notifications (PR #35), 008 refunds (PR #38) and 009 agent
-- commission (PR #39) are already claimed by open PRs based on the
-- same main. Merge this after them, or renumber if they do not land.
-- Run once after 001_user.sql and 005_payment.sql.

-- FR-25: every money movement and admin action, with who/when/why.
-- Append-only by convention: the application only INSERTs and SELECTs.
CREATE TABLE audit_log (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    actor_id UUID REFERENCES users(id) ON DELETE SET NULL,
    actor_role TEXT NOT NULL DEFAULT 'system',
    action TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_reference TEXT NOT NULL,
    amount NUMERIC(19, 2),
    reason TEXT,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at pg_catalog.timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_audit_log_entity
    ON audit_log (entity_type, entity_reference, created_at DESC);
CREATE INDEX idx_audit_log_actor
    ON audit_log (actor_id, created_at DESC);
CREATE INDEX idx_audit_log_action
    ON audit_log (action, created_at DESC);

-- FR-26: one row per settlement file compared, one item per
-- difference flagged for support. Matched payments are counted on
-- the report, not stored as items.
CREATE TABLE reconciliation_reports (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    biller_code TEXT,
    settlement_date DATE NOT NULL,
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    settlement_count INTEGER NOT NULL CHECK (settlement_count >= 0),
    matched_count INTEGER NOT NULL CHECK (matched_count >= 0),
    difference_count INTEGER NOT NULL CHECK (difference_count >= 0),
    created_at pg_catalog.timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE reconciliation_items (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    report_id UUID NOT NULL
        REFERENCES reconciliation_reports(id) ON DELETE CASCADE,
    reference TEXT NOT NULL,
    difference_type TEXT NOT NULL CHECK (
        difference_type IN (
            'unknown_reference',
            'missing_from_settlement',
            'amount_mismatch',
            'status_mismatch',
            'duplicate_in_settlement'
        )
    ),
    settlement_amount NUMERIC(19, 2),
    settlement_status TEXT,
    paylink_amount NUMERIC(19, 2),
    paylink_status TEXT,
    detail TEXT NOT NULL,
    created_at pg_catalog.timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_reconciliation_items_report
    ON reconciliation_items (report_id);
