-- FR-22: prevent duplicate notifications for the same payment event +
-- channel, including under Redis Streams redelivery.
--
-- This is a new migration instead of an edit to the already-merged
-- 007_notification.sql, so databases that already ran 007 receive the
-- index. It is also safe on a database that ran the short-lived modified
-- 007 from PR #43: any existing index with this name is dropped and
-- recreated with the definition below.
--
-- Existing duplicates (possible before this index existed) are removed
-- first, keeping the most useful row per payment/event/channel: a sent
-- notification wins, then pending, failed, and undelivered; ties keep the
-- earliest row.
DROP INDEX IF EXISTS uq_notifications_payment_event_channel;

DELETE FROM notifications AS duplicate
USING (
    SELECT
        id,
        ROW_NUMBER() OVER (
            PARTITION BY payment_id, event_type, channel
            ORDER BY
                CASE status
                    WHEN 'sent' THEN 0
                    WHEN 'pending' THEN 1
                    WHEN 'failed' THEN 2
                    ELSE 3
                END,
                created_at ASC,
                id ASC
        ) AS duplicate_rank
    FROM notifications
    WHERE payment_id IS NOT NULL
) AS ranked
WHERE duplicate.id = ranked.id
  AND ranked.duplicate_rank > 1;

CREATE UNIQUE INDEX uq_notifications_payment_event_channel
    ON notifications (payment_id, event_type, channel)
    WHERE payment_id IS NOT NULL;
