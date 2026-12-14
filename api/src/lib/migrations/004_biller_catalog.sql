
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
