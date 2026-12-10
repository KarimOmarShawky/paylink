CREATE TABLE wallets (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    user_id UUID NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    created_at pg_catalog.timestamptz NOT NULL DEFAULT now(),
    updated_at pg_catalog.timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_wallets_user_id
    ON wallets (user_id);
