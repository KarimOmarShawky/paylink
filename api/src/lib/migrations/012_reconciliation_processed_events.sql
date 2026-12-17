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
    file_fingerprint TEXT,
    received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    published_at TIMESTAMPTZ,
    publish_attempts INTEGER NOT NULL DEFAULT 0
        CHECK (publish_attempts >= 0),
    next_publish_attempt_at TIMESTAMPTZ,
    publish_dead_at TIMESTAMPTZ,
    last_publish_error TEXT
);

ALTER TABLE reconciliation_settlement_events
    ADD COLUMN IF NOT EXISTS file_fingerprint TEXT,
    ADD COLUMN IF NOT EXISTS received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS publish_attempts INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS next_publish_attempt_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS publish_dead_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS last_publish_error TEXT;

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
            ('reconciliation_settlement_events', 'file_fingerprint', 'text'),
            ('reconciliation_settlement_events', 'received_at', 'timestamp with time zone'),
            ('reconciliation_settlement_events', 'published_at', 'timestamp with time zone'),
            ('reconciliation_settlement_events', 'publish_attempts', 'integer'),
            ('reconciliation_settlement_events', 'next_publish_attempt_at', 'timestamp with time zone'),
            ('reconciliation_settlement_events', 'publish_dead_at', 'timestamp with time zone'),
            ('reconciliation_settlement_events', 'last_publish_error', 'text'),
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
         WHERE conname = 'reconciliation_resolutions_outcome_check'
           AND conrelid = 'reconciliation_resolutions'::regclass
    ) THEN
        ALTER TABLE reconciliation_resolutions
            ADD CONSTRAINT reconciliation_resolutions_outcome_check
            CHECK (outcome IN ('completed', 'failed'));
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

-- Same settlement file under a different Idempotency-Key is the
-- same intake: one fingerprint, one report.
CREATE UNIQUE INDEX IF NOT EXISTS uq_reconciliation_settlement_file_fingerprint
    ON reconciliation_settlement_events (file_fingerprint)
    WHERE file_fingerprint IS NOT NULL;

-- Structural validation: a pre-existing partial table must fail
-- here, loudly, instead of passing on column types alone and then
-- breaking runtime dedupe/audit queries. Checks NOT NULL, primary
-- keys, foreign keys, check constraints and index definitions.
DO $$
DECLARE
    expected RECORD;
    actual TEXT;
BEGIN
    FOR expected IN
        SELECT * FROM (VALUES
            ('reconciliation_settlement_events', 'event_id'),
            ('reconciliation_settlement_events', 'uploaded_by'),
            ('reconciliation_settlement_events', 'uploaded_by_role'),
            ('reconciliation_settlement_events', 'settlement'),
            ('reconciliation_settlement_events', 'received_at'),
            ('reconciliation_settlement_events', 'publish_attempts'),
            ('reconciliation_processed_events', 'event_id'),
            ('reconciliation_processed_events', 'processed_at'),
            ('reconciliation_reports', 'id'),
            ('reconciliation_reports', 'settlement_date'),
            ('reconciliation_reports', 'settlement_count'),
            ('reconciliation_reports', 'matched_count'),
            ('reconciliation_reports', 'resolved_count'),
            ('reconciliation_reports', 'difference_count'),
            ('reconciliation_reports', 'created_at'),
            ('reconciliation_items', 'id'),
            ('reconciliation_items', 'report_id'),
            ('reconciliation_items', 'reference'),
            ('reconciliation_items', 'difference_type'),
            ('reconciliation_items', 'detail'),
            ('reconciliation_resolutions', 'event_id'),
            ('reconciliation_resolutions', 'report_id'),
            ('reconciliation_resolutions', 'reference'),
            ('reconciliation_resolutions', 'outcome'),
            ('reconciliation_resolutions', 'created_at')
        ) AS v(table_name, column_name)
    LOOP
        SELECT is_nullable INTO actual
          FROM information_schema.columns
         WHERE table_schema = current_schema()
           AND table_name = expected.table_name
           AND column_name = expected.column_name;
        IF actual IS NULL OR actual <> 'NO' THEN
            RAISE EXCEPTION
                'Migration 012: %.% must be NOT NULL',
                expected.table_name, expected.column_name;
        END IF;
    END LOOP;

    FOR expected IN
        SELECT * FROM (VALUES
            ('reconciliation_settlement_events', 'PRIMARY KEY (event_id)'),
            ('reconciliation_processed_events', 'PRIMARY KEY (event_id)'),
            ('reconciliation_reports', 'PRIMARY KEY (id)'),
            ('reconciliation_items', 'PRIMARY KEY (id)'),
            ('reconciliation_resolutions', 'PRIMARY KEY (event_id, reference)')
        ) AS v(table_name, definition)
    LOOP
        SELECT pg_get_constraintdef(oid) INTO actual
          FROM pg_constraint
         WHERE conrelid = expected.table_name::regclass
           AND contype = 'p';
        IF actual IS NULL OR actual <> expected.definition THEN
            RAISE EXCEPTION
                'Migration 012: % primary key must be %, found %',
                expected.table_name, expected.definition,
                COALESCE(actual, 'missing');
        END IF;
    END LOOP;

    FOR expected IN
        SELECT * FROM (VALUES
            ('reconciliation_settlement_events',
             'FOREIGN KEY (uploaded_by) REFERENCES users(id)'),
            ('reconciliation_reports',
             'FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL'),
            ('reconciliation_reports',
             'FOREIGN KEY (source_event_id) REFERENCES reconciliation_settlement_events(event_id)'),
            ('reconciliation_items',
             'FOREIGN KEY (report_id) REFERENCES reconciliation_reports(id) ON DELETE CASCADE'),
            ('reconciliation_resolutions',
             'FOREIGN KEY (event_id) REFERENCES reconciliation_settlement_events(event_id)'),
            ('reconciliation_resolutions',
             'FOREIGN KEY (report_id) REFERENCES reconciliation_reports(id) ON DELETE CASCADE')
        ) AS v(table_name, definition)
    LOOP
        IF NOT EXISTS (
            SELECT 1 FROM pg_constraint
             WHERE conrelid = expected.table_name::regclass
               AND contype = 'f'
               AND pg_get_constraintdef(oid) = expected.definition
        ) THEN
            RAISE EXCEPTION
                'Migration 012: % must have foreign key %',
                expected.table_name, expected.definition;
        END IF;
    END LOOP;

    FOR expected IN
        SELECT * FROM (VALUES
            ('reconciliation_settlement_events', 'support'),
            ('reconciliation_settlement_events', 'publish_attempts >= 0'),
            ('reconciliation_reports', 'resolved_count >= 0'),
            ('reconciliation_resolutions', 'completed'),
            ('reconciliation_items', 'biller_mismatch')
        ) AS v(table_name, fragment)
    LOOP
        IF NOT EXISTS (
            SELECT 1 FROM pg_constraint
             WHERE conrelid = expected.table_name::regclass
               AND contype = 'c'
               AND pg_get_constraintdef(oid) LIKE '%' || expected.fragment || '%'
        ) THEN
            RAISE EXCEPTION
                'Migration 012: % must have a check constraint containing %',
                expected.table_name, expected.fragment;
        END IF;
    END LOOP;

    FOR expected IN
        SELECT * FROM (VALUES
            ('uq_reconciliation_reports_source_event', 'source_event_id'),
            ('uq_reconciliation_settlement_file_fingerprint', 'file_fingerprint'),
            ('idx_reconciliation_resolutions_unnotified', 'notified_at IS NULL'),
            ('idx_reconciliation_settlement_events_relay', 'published_at IS NULL')
        ) AS v(index_name, fragment)
    LOOP
        SELECT indexdef INTO actual
          FROM pg_indexes
         WHERE schemaname = current_schema()
           AND indexname = expected.index_name;
        IF actual IS NULL OR actual NOT LIKE '%' || expected.fragment || '%' THEN
            RAISE EXCEPTION
                'Migration 012: index % must contain %, found %',
                expected.index_name, expected.fragment,
                COALESCE(actual, 'missing');
        END IF;
        IF expected.index_name LIKE 'uq_%'
           AND actual NOT LIKE 'CREATE UNIQUE INDEX%' THEN
            RAISE EXCEPTION
                'Migration 012: index % must be unique, found %',
                expected.index_name, actual;
        END IF;
    END LOOP;
END $$;

COMMIT;
