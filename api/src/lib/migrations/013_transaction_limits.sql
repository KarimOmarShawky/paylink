-- Configurable transaction limits (FR-18, FR-24, NFR-9).
-- A single global configuration row stores the active per-transaction
-- bounds and daily limits per verification level so admins can update
-- them without redeploying.

CREATE TABLE IF NOT EXISTS transaction_limits (
    id TEXT PRIMARY KEY DEFAULT 'global' CHECK (id = 'global'),
    min_amount NUMERIC(19, 2) NOT NULL CHECK (min_amount > 0),
    max_amount NUMERIC(19, 2) NOT NULL CHECK (max_amount >= min_amount),
    basic_daily_limit NUMERIC(19, 2) NOT NULL CHECK (basic_daily_limit > 0),
    verified_daily_limit NUMERIC(19, 2) NOT NULL
        CHECK (verified_daily_limit >= basic_daily_limit),
    updated_at pg_catalog.timestamptz NOT NULL DEFAULT now()
);

INSERT INTO transaction_limits (
    id,
    min_amount,
    max_amount,
    basic_daily_limit,
    verified_daily_limit
)
VALUES ('global', 5.00, 10000.00, 5000.00, 30000.00)
ON CONFLICT (id) DO NOTHING;
