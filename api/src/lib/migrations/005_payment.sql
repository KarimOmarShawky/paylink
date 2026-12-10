-- Payment Processing tables (FR-9 to FR-13, FR-18, FR-20).
-- Run once after 001_user.sql, 002_wallet.sql and 003_ledger.sql.
-- 004 is reserved for Amal's Biller Catalog migration, so this is 005.
-- biller_code / service_code are snapshots for now; they become foreign
-- keys to the Biller Catalog when that module is merged.

CREATE TABLE payments (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    reference TEXT NOT NULL UNIQUE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    wallet_id UUID NOT NULL REFERENCES wallets(id) ON DELETE CASCADE,
    biller_code TEXT NOT NULL,
    service_code TEXT NOT NULL,
    bill_reference TEXT NOT NULL,
    amount NUMERIC(19, 2) NOT NULL CHECK (amount > 0),
    fee_amount NUMERIC(19, 2) NOT NULL DEFAULT 0 CHECK (fee_amount >= 0),
    total_amount NUMERIC(19, 2) NOT NULL
        CHECK (total_amount = amount + fee_amount),
    status TEXT NOT NULL DEFAULT 'initiated' CHECK (
        status IN (
            'initiated',
            'funds_held',
            'sent_to_biller',
            'completed',
            'failed',
            'unknown',
            'refunded',
            'rejected'
        )
    ),
    idempotency_key TEXT NOT NULL,
    failure_reason TEXT,
    created_at pg_catalog.timestamptz NOT NULL DEFAULT now(),
    updated_at pg_catalog.timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id, idempotency_key)
);

CREATE INDEX idx_payments_user_created_at
    ON payments (user_id, created_at DESC);

CREATE INDEX idx_payments_status
    ON payments (status);

CREATE TABLE payment_state_changes (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    sequence BIGINT GENERATED ALWAYS AS IDENTITY UNIQUE,
    payment_id UUID NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
    from_status TEXT CHECK (
        from_status IN (
            'initiated',
            'funds_held',
            'sent_to_biller',
            'completed',
            'failed',
            'unknown',
            'refunded',
            'rejected'
        )
    ),
    to_status TEXT NOT NULL CHECK (
        to_status IN (
            'initiated',
            'funds_held',
            'sent_to_biller',
            'completed',
            'failed',
            'unknown',
            'refunded',
            'rejected'
        )
    ),
    reason TEXT,
    created_at pg_catalog.timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_payment_state_changes_payment_created_at
    ON payment_state_changes (payment_id, sequence ASC);
