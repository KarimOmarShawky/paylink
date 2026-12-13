CREATE TABLE fee_rules (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    service_type TEXT NOT NULL CHECK (char_length(trim(service_type)) > 0),
    biller_code TEXT,
    fee_model TEXT NOT NULL CHECK (fee_model IN ('fixed', 'percentage', 'tiered')),
    fixed_amount NUMERIC(19, 2) CHECK (fixed_amount IS NULL OR fixed_amount >= 0),
    percentage_rate NUMERIC(7, 4) CHECK (
        percentage_rate IS NULL OR (percentage_rate >= 0 AND percentage_rate <= 100)
    ),
    min_fee NUMERIC(19, 2) CHECK (min_fee IS NULL OR min_fee >= 0),
    tier_threshold NUMERIC(19, 2) CHECK (tier_threshold IS NULL OR tier_threshold >= 0),
    lower_tier_fee NUMERIC(19, 2) CHECK (lower_tier_fee IS NULL OR lower_tier_fee >= 0),
    upper_tier_fee NUMERIC(19, 2) CHECK (upper_tier_fee IS NULL OR upper_tier_fee >= 0),
    commission_rate NUMERIC(5, 4) NOT NULL DEFAULT 0.4000 CHECK (
        commission_rate >= 0 AND commission_rate <= 1
    ),
    is_active BOOLEAN NOT NULL DEFAULT true,
    created_at pg_catalog.timestamptz NOT NULL DEFAULT now(),
    updated_at pg_catalog.timestamptz NOT NULL DEFAULT now(),
    CHECK (fee_model <> 'fixed' OR fixed_amount IS NOT NULL),
    CHECK (
        fee_model <> 'percentage'
        OR (percentage_rate IS NOT NULL AND min_fee IS NOT NULL)
    ),
    CHECK (
        fee_model <> 'tiered'
        OR (
            tier_threshold IS NOT NULL
            AND lower_tier_fee IS NOT NULL
            AND upper_tier_fee IS NOT NULL
        )
    )
);

CREATE UNIQUE INDEX uq_fee_rules_active_service_default
    ON fee_rules (service_type)
    WHERE biller_code IS NULL AND is_active = true;

CREATE UNIQUE INDEX uq_fee_rules_active_service_biller
    ON fee_rules (service_type, biller_code)
    WHERE biller_code IS NOT NULL AND is_active = true;

CREATE TABLE fee_promotions (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    biller_code TEXT NOT NULL CHECK (char_length(trim(biller_code)) > 0),
    service_type TEXT,
    start_at pg_catalog.timestamptz NOT NULL,
    end_at pg_catalog.timestamptz NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT true,
    created_at pg_catalog.timestamptz NOT NULL DEFAULT now(),
    updated_at pg_catalog.timestamptz NOT NULL DEFAULT now(),
    CHECK (end_at >= start_at)
);

CREATE INDEX idx_fee_promotions_biller_window
    ON fee_promotions (lower(biller_code), start_at, end_at)
    WHERE is_active = true;

-- Default fee rules required by FR-16 (US-13) and FR-17 (US-14).
INSERT INTO fee_rules (
    service_type, fee_model, fixed_amount, 
    percentage_rate, min_fee, tier_threshold,
    lower_tier_fee,upper_tier_fee,commission_rate
)
VALUES
    ('electricity', 'fixed', 2.50, NULL, NULL, NULL, NULL, NULL, 0.4000),
    ('water', 'fixed', 2.50, NULL, NULL, NULL, NULL, NULL, 0.4000),
    ('mobile_topup', 'percentage', NULL, 1.5000, 1.00, NULL, NULL, NULL, 0.4000),
    ('internet', 'tiered', NULL, NULL, NULL, 200.00, 2.00, 4.00, 0.4000)
ON CONFLICT DO NOTHING;
