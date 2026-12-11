CREATE TABLE ledger_entries (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    wallet_id UUID NOT NULL REFERENCES wallets(id) ON DELETE RESTRICT,
    type TEXT NOT NULL CHECK (
        type IN ('topup', 'hold', 'charge', 'release', 'refund', 'fee', 'commission')
    ),
    bucket TEXT NOT NULL CHECK (bucket IN ('available', 'held')),
    amount NUMERIC(19, 2) NOT NULL CHECK (amount <> 0),
    reference TEXT,
    created_at pg_catalog.timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_ledger_entries_wallet_created_at
    ON ledger_entries (wallet_id, created_at DESC, id DESC)
    INCLUDE (amount, type, bucket, reference);

CREATE INDEX idx_ledger_entries_wallet_bucket
    ON ledger_entries (wallet_id, bucket);
