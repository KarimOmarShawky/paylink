-- Agent commission (FR-17, brief section 2.6): 40% of the service fee,
-- credited to the agent's wallet when the payment completes.
-- 004 is Amal's Biller Catalog, 007 is Notifications (PR #35) and 008 is
-- refund requests (PR #38), so this is 009 regardless of merge order.
-- Existing payments get agent_id NULL and commission_amount 0, which is
-- correct: no agent was recorded for them and nothing is credited.

ALTER TABLE payments
    ADD COLUMN IF NOT EXISTS agent_id UUID REFERENCES users(id) ON DELETE RESTRICT,
    ADD COLUMN IF NOT EXISTS commission_amount NUMERIC(19, 2) NOT NULL DEFAULT 0
        CHECK (commission_amount >= 0);

-- Commission is a share of the fee, never more than the fee itself, and
-- only an agent-assisted payment can carry one.
ALTER TABLE payments
    ADD CONSTRAINT payments_commission_within_fee
        CHECK (commission_amount <= fee_amount),
    ADD CONSTRAINT payments_commission_needs_agent
        CHECK (commission_amount = 0 OR agent_id IS NOT NULL);

CREATE INDEX IF NOT EXISTS idx_payments_agent_created_at
    ON payments (agent_id, created_at DESC)
    WHERE agent_id IS NOT NULL;
