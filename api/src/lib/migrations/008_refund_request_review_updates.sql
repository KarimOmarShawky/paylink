-- Normalize existing refund statuses and allow a new request after rejection.
ALTER TABLE refund_requests
    DROP CONSTRAINT IF EXISTS refund_requests_status_check;

ALTER TABLE refund_requests
    DROP CONSTRAINT IF EXISTS refund_requests_payment_unique;

UPDATE refund_requests
SET status = LOWER(status);

ALTER TABLE refund_requests
    ALTER COLUMN status SET DEFAULT 'pending';

ALTER TABLE refund_requests
    ADD CONSTRAINT refund_requests_status_check
    CHECK (status IN ('pending', 'approved', 'rejected'));

CREATE UNIQUE INDEX IF NOT EXISTS refund_requests_one_active_per_payment
    ON refund_requests (payment_id)
    WHERE status IN ('pending', 'approved');
