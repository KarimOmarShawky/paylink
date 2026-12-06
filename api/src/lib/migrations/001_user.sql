CREATE TABLE users (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    national_id TEXT NOT NULL UNIQUE,
    full_name TEXT NOT NULL,
    phone_number TEXT NOT NULL UNIQUE,
    email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'customer'
        CHECK (role IN ('customer', 'agent', 'support', 'admin')),
    verification_level TEXT NOT NULL DEFAULT 'basic'
        CHECK (verification_level IN ('basic', 'verified')),
    status TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'blocked')),
    blocked_until pg_catalog.timestamptz,
    block_reason TEXT,
    created_at pg_catalog.timestamptz NOT NULL DEFAULT now(),
    updated_at pg_catalog.timestamptz NOT NULL DEFAULT now()
);
