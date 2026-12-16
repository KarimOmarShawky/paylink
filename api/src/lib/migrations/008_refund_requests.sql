-- FR-27 refund requests. Numbered 008: 007 is Notifications and
-- 009 is agent commission, both already on main.
CREATE TABLE IF NOT EXISTS refund_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    payment_id UUID NOT NULL REFERENCES payments(id),
    user_id UUID NOT NULL REFERENCES users(id),
    amount NUMERIC(19, 2) NOT NULL CHECK (amount > 0),
    reason TEXT,
    status VARCHAR(20) NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'approved', 'rejected')),
    rejection_reason TEXT,
    reviewed_by UUID REFERENCES users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    reviewed_at TIMESTAMPTZ
);

-- One pending or approved request per payment; a rejected request does not
-- block asking again.
CREATE UNIQUE INDEX IF NOT EXISTS refund_requests_one_active_per_payment
    ON refund_requests (payment_id)
    WHERE status IN ('pending', 'approved');


-- FR-25 audit rows for refund requests go to the single audit_log
-- table created by 010_audit_reconciliation.sql (actor_role,
-- entity_type, entity_reference, amount, reason, metadata). This
-- migration deliberately does not create its own audit_log: two
-- different audit_log schemas cannot both exist, and 010 is the
-- one every other module writes to. Apply 010 before starting
-- the API, as with payment/top-up audit rows.
