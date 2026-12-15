
-- 1. Companies that provide bills and services
CREATE TABLE billers (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    protocol TEXT NOT NULL
        CHECK (protocol IN ('rest_json', 'soap_xml', 'async_rest_json')),
    status TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'disabled')),
    timeout_seconds INTEGER NOT NULL DEFAULT 10
        CHECK (timeout_seconds > 0),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Services offered by each biller
CREATE TABLE services (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    biller_id UUID NOT NULL
        REFERENCES billers(id) ON DELETE RESTRICT,
    service_type TEXT NOT NULL,
    name TEXT NOT NULL,
    min_amount NUMERIC(12, 2) NOT NULL
        CHECK (min_amount >= 0),
    max_amount NUMERIC(12, 2) NOT NULL
        CHECK (max_amount >= min_amount),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    UNIQUE (biller_id, service_type)
);

-- 3. Information required from the customer for each service
CREATE TABLE input_fields (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    service_id UUID NOT NULL
        REFERENCES services(id) ON DELETE RESTRICT,
    field_name TEXT NOT NULL,
    label TEXT NOT NULL,
    validation_regex TEXT,
    is_required BOOLEAN NOT NULL DEFAULT TRUE,
    UNIQUE (service_id, field_name)
);

-- Indexes for common catalog lookups
CREATE INDEX idx_services_biller_id ON services(biller_id);
CREATE INDEX idx_input_fields_service_id ON input_fields(service_id);

-- 4. Asynchronous biller callbacks (FR-14, hard case 6).
-- One row per provider callback_id: the UNIQUE constraint is what makes a
-- duplicated TopUpNet callback safe. The first delivery claims the row
-- (status 'processing'), settles the payment, then marks it 'processed'.
-- A duplicate delivery finds the row and is ignored and logged instead of
-- settling (and charging/refunding) a second time. If settling fails the
-- row is marked 'failed' so the provider's retry can claim it again.
CREATE TABLE biller_callbacks (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    provider TEXT NOT NULL,
    callback_id TEXT NOT NULL,
    transaction_id TEXT NOT NULL,
    outcome TEXT NOT NULL CHECK (outcome IN ('success', 'failed')),
    status TEXT NOT NULL DEFAULT 'processing'
        CHECK (status IN ('processing', 'processed', 'failed')),
    payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    processed_at TIMESTAMPTZ,
    UNIQUE (provider, callback_id)
);

CREATE INDEX idx_biller_callbacks_transaction
    ON biller_callbacks (provider, transaction_id);

-- 5. Seed the three billers from the brief (FR-15) so a fresh
-- `docker compose up` + migrations gives a working catalog (FR-7) and
-- bill inquiry (FR-8) with no manual admin setup. service_type values
-- match the seeded fee rules in 006_fee.sql (electricity / water /
-- mobile_topup) so fee calculation finds its rule. Amount limits are the
-- brief's single-payment limits (5..10,000 EGP, FR-18). Every insert is
-- idempotent: re-running the seed changes nothing.
INSERT INTO billers (code, name, protocol, status, timeout_seconds)
VALUES
    ('ELECTROCO', 'ElectroCo', 'rest_json', 'active', 10),
    ('AQUACO', 'AquaCo', 'soap_xml', 'active', 10),
    ('TOPUPNET', 'TopUpNet', 'async_rest_json', 'active', 10)
ON CONFLICT (code) DO NOTHING;

INSERT INTO services (biller_id, service_type, name, min_amount, max_amount, is_active)
SELECT b.id, seed.service_type, seed.name, seed.min_amount, seed.max_amount, TRUE
FROM billers b
JOIN (VALUES
    ('ELECTROCO', 'electricity', 'Electricity Bill', 5.00, 10000.00),
    ('AQUACO', 'water', 'Water Bill', 5.00, 10000.00),
    ('TOPUPNET', 'mobile_topup', 'Mobile Top-Up', 5.00, 10000.00)
) AS seed (biller_code, service_type, name, min_amount, max_amount)
    ON seed.biller_code = b.code
ON CONFLICT (biller_id, service_type) DO NOTHING;

INSERT INTO input_fields (service_id, field_name, label, validation_regex, is_required)
SELECT s.id, seed.field_name, seed.label, seed.validation_regex, TRUE
FROM services s
JOIN billers b ON b.id = s.biller_id
JOIN (VALUES
    ('ELECTROCO', 'electricity', 'meter_number', 'Meter Number', '^[0-9]{5,20}$'),
    ('AQUACO', 'water', 'account_number', 'Account Number', '^[0-9]{5,20}$'),
    ('TOPUPNET', 'mobile_topup', 'phone_number', 'Phone Number', '^01[0-9]{9}$')
) AS seed (biller_code, service_type, field_name, label, validation_regex)
    ON seed.biller_code = b.code AND seed.service_type = s.service_type
ON CONFLICT (service_id, field_name) DO NOTHING;
