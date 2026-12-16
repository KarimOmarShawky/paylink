CREATE TABLE notifications (
    id UUID PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    payment_id UUID,
    payment_reference TEXT,
    event_type TEXT NOT NULL CHECK (
        event_type IN ('payment_completed', 'payment_failed', 'payment_rejected', 'generic')
    ),
    channel TEXT NOT NULL CHECK (channel IN ('sms', 'push', 'email')),
    recipient TEXT NOT NULL CHECK (char_length(trim(recipient)) > 0),
    subject TEXT,
    message TEXT NOT NULL CHECK (char_length(trim(message)) > 0),
    failure_reason TEXT,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (
        status IN ('pending', 'sent', 'failed', 'undelivered')
    ),
    retry_count INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
    max_retries INTEGER NOT NULL DEFAULT 3 CHECK (max_retries >= 0),
    last_error TEXT,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    sent_at pg_catalog.timestamptz,
    next_retry_at pg_catalog.timestamptz,
    created_at pg_catalog.timestamptz NOT NULL DEFAULT now(),
    updated_at pg_catalog.timestamptz NOT NULL DEFAULT now(),
    CHECK (retry_count <= max_retries)
);

CREATE INDEX idx_notifications_user_created_at
    ON notifications (user_id, created_at DESC);

CREATE INDEX idx_notifications_payment_id
    ON notifications (payment_id)
    WHERE payment_id IS NOT NULL;

CREATE INDEX idx_notifications_status_retry
    ON notifications (status, next_retry_at)
    WHERE status IN ('pending', 'failed');

-- Prevent duplicate notifications for the same payment event + channel
-- even under concurrent deliveries or Redis Stream consumer redeliveries.
CREATE UNIQUE INDEX uq_notifications_payment_event_channel
    ON notifications (payment_id, event_type, channel)
    WHERE payment_id IS NOT NULL;