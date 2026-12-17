-- FR-26 event flow: durable settlement-file intake/outbox, consumer
-- dedupe, report source link and Unknown-resolution count.
-- Numbered 012 after 011_notification_dedupe_index.sql.
-- Run once after 001_user.sql, 005_payment.sql and
-- 010_audit_reconciliation.sql. Safe to re-run: missing columns are
-- added, and a pre-existing partial/different table fails loudly
-- instead of being silently trusted.

BEGIN;

-- Written by the authenticated support/admin upload before the
-- SettlementFileReceived event is published. The consumer only trusts
-- events matching this row, so a forged Redis entry cannot invent an
-- uploader identity for the report or the audit log. published_at is
-- set only after Redis XADD succeeds; publish_attempts /
-- next_publish_attempt_at drive the outbox relay backoff and cap.
CREATE TABLE IF NOT EXISTS reconciliation_settlement_events (
    event_id UUID PRIMARY KEY,
    uploaded_by UUID NOT NULL REFERENCES users(id),
    uploaded_by_role TEXT NOT NULL
        CHECK (uploaded_by_role IN ('support', 'admin')),
    settlement JSONB NOT NULL,
    received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    published_at TIMESTAMPTZ,
    publish_attempts INTEGER NOT NULL DEFAULT 0
        CHECK (publish_attempts >= 0),
    next_publish_attempt_at TIMESTAMPTZ
);

ALTER TABLE reconciliation_settlement_events
    ADD COLUMN IF NOT EXISTS received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS publish_attempts INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS next_publish_attempt_at TIMESTAMPTZ;

-- Written in the same transaction as the report, any Unknown
-- resolution, and their audit rows. A redelivered event conflicts
-- here and creates no second report or money movement.
CREATE TABLE IF NOT EXISTS reconciliation_processed_events (
    event_id UUID PRIMARY KEY,
    processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE reconciliation_processed_events
    ADD COLUMN IF NOT EXISTS processed_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

ALTER TABLE reconciliation_reports
    ADD COLUMN IF NOT EXISTS resolved_count INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS source_event_id UUID;

-- ADR-004: Unknown resolutions are saved in the report transaction
-- before customer notification is published. notified_at lets a
-- duplicate event/request recover a notification lost to a crash
-- after commit; notification dedupe prevents a second message.
CREATE TABLE IF NOT EXISTS reconciliation_resolutions (
    event_id UUID NOT NULL
        REFERENCES reconciliation_settlement_events(event_id),
    report_id UUID NOT NULL
        REFERENCES reconciliation_reports(id) ON DELETE CASCADE,
    reference TEXT NOT NULL,
    outcome TEXT NOT NULL CHECK (outcome IN ('completed', 'failed')),
    notified_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (event_id, reference)
);

ALTER TABLE reconciliation_resolutions
    ADD COLUMN IF NOT EXISTS notified_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- Fail on partial/different pre-existing tables rather than letting
-- runtime queries discover the mismatch during reconciliation.
DO $$
DECLARE
    expected RECORD;
    actual_type TEXT;
BEGIN
    FOR expected IN
        SELECT * FROM (VALUES
            ('reconciliation_settlement_events', 'event_id', 'uuid'),
            ('reconciliation_settlement_events', 'uploaded_by', 'uuid'),
            ('reconciliation_settlement_events', 'uploaded_by_role', 'text'),
            ('reconciliation_settlement_events', 'settlement', 'jsonb'),
            ('reconciliation_settlement_events', 'received_at', 'timestamp with time zone'),
            ('reconciliation_settlement_events', 'published_at', 'timestamp with time zone'),
            ('reconciliation_settlement_events', 'publish_attempts', 'integer'),
            ('reconciliation_settlement_events', 'next_publish_attempt_at', 'timestamp with time zone'),
            ('reconciliation_processed_events', 'event_id', 'uuid'),
            ('reconciliation_processed_events', 'processed_at', 'timestamp with time zone'),
            ('reconciliation_reports', 'id', 'uuid'),
            ('reconciliation_reports', 'biller_code', 'text'),
            ('reconciliation_reports', 'settlement_date', 'date'),
            ('reconciliation_reports', 'created_by', 'uuid'),
            ('reconciliation_reports', 'settlement_count', 'integer'),
            ('reconciliation_reports', 'matched_count', 'integer'),
            ('reconciliation_reports', 'resolved_count', 'integer'),
            ('reconciliation_reports', 'difference_count', 'integer'),
            ('reconciliation_reports', 'source_event_id', 'uuid'),
            ('reconciliation_items', 'report_id', 'uuid'),
            ('reconciliation_items', 'reference', 'text'),
            ('reconciliation_items', 'difference_type', 'text'),
            ('reconciliation_items', 'settlement_amount', 'numeric'),
            ('reconciliation_items', 'settlement_status', 'text'),
            ('reconciliation_items', 'paylink_amount', 'numeric'),
            ('reconciliation_items', 'paylink_status', 'text'),
            ('reconciliation_items', 'detail', 'text'),
            ('reconciliation_resolutions', 'event_id', 'uuid'),
            ('reconciliation_resolutions', 'report_id', 'uuid'),
            ('reconciliation_resolutions', 'reference', 'text'),
            ('reconciliation_resolutions', 'outcome', 'text'),
            ('reconciliation_resolutions', 'notified_at', 'timestamp with time zone'),
            ('reconciliation_resolutions', 'created_at', 'timestamp with time zone')
        ) AS v(table_name, column_name, data_type)
    LOOP
        SELECT data_type INTO actual_type
          FROM information_schema.columns
         WHERE table_schema = current_schema()
           AND table_name = expected.table_name
           AND column_name = expected.column_name;
        IF actual_type IS NULL OR actual_type <> expected.data_type THEN
            RAISE EXCEPTION
                'Migration 012: %.% must be %, found %',
                expected.table_name, expected.column_name,
                expected.data_type, COALESCE(actual_type, 'missing');
        END IF;
    END LOOP;
END $$;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conname = 'reconciliation_settlement_events_role_check'
           AND conrelid = 'reconciliation_settlement_events'::regclass
    ) THEN
        ALTER TABLE reconciliation_settlement_events
            ADD CONSTRAINT reconciliation_settlement_events_role_check
            CHECK (uploaded_by_role IN ('support', 'admin'));
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conname = 'reconciliation_settlement_events_attempts_check'
           AND conrelid = 'reconciliation_settlement_events'::regclass
    ) THEN
        ALTER TABLE reconciliation_settlement_events
            ADD CONSTRAINT reconciliation_settlement_events_attempts_check
            CHECK (publish_attempts >= 0);
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conname = 'reconciliation_reports_resolved_count_check'
           AND conrelid = 'reconciliation_reports'::regclass
    ) THEN
        ALTER TABLE reconciliation_reports
            ADD CONSTRAINT reconciliation_reports_resolved_count_check
            CHECK (resolved_count >= 0);
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conname = 'reconciliation_reports_source_event_fk'
           AND conrelid = 'reconciliation_reports'::regclass
    ) THEN
        ALTER TABLE reconciliation_reports
            ADD CONSTRAINT reconciliation_reports_source_event_fk
            FOREIGN KEY (source_event_id)
            REFERENCES reconciliation_settlement_events(event_id);
    END IF;
END $$;

-- Allow the biller_mismatch difference type. Replace any older
-- difference_type check from migration 010 with the full list.
DO $$
DECLARE
    constraint_name TEXT;
BEGIN
    FOR constraint_name IN
        SELECT conname
          FROM pg_constraint
         WHERE conrelid = 'reconciliation_items'::regclass
           AND contype = 'c'
           AND pg_get_constraintdef(oid) LIKE '%difference_type%'
    LOOP
        EXECUTE format(
            'ALTER TABLE reconciliation_items DROP CONSTRAINT %I',
            constraint_name
        );
    END LOOP;
    ALTER TABLE reconciliation_items
        ADD CONSTRAINT reconciliation_items_difference_type_check
        CHECK (
            difference_type IN (
                'unknown_reference',
                'missing_from_settlement',
                'amount_mismatch',
                'status_mismatch',
                'duplicate_in_settlement',
                'biller_mismatch'
            )
        );
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_reconciliation_reports_source_event
    ON reconciliation_reports (source_event_id)
    WHERE source_event_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_reconciliation_resolutions_unnotified
    ON reconciliation_resolutions (event_id)
    WHERE notified_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_reconciliation_settlement_events_relay
    ON reconciliation_settlement_events
       (next_publish_attempt_at, received_at)
    WHERE published_at IS NULL;

COMMIT;
