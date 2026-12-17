import { Pool } from 'pg';
import { DbExecutor } from '../../lib/db';
import {
  Notification,
  NotificationChannel,
  NotificationEventType,
  NotificationStatus,
} from './notification.model';

const NOTIFICATION_COLUMNS = `
  id, user_id, payment_id,
  payment_reference, event_type,
  channel, recipient, subject, message,
  failure_reason, status, retry_count,
  max_retries, last_error, metadata,
  sent_at, next_retry_at,
  created_at, updated_at
`;

export interface CreateNotificationRecord {
  user_id: string;
  payment_id: string | null;
  payment_reference: string | null;
  event_type: NotificationEventType;
  channel: NotificationChannel;
  recipient: string;
  subject: string | null;
  message: string;
  failure_reason: string | null;
  max_retries: number;
  metadata: Record<string, unknown>;
}

export interface ListUserNotificationsFilter {
  limit: number;
  offset: number;
  channel?: NotificationChannel;
  status?: NotificationStatus;
}

export interface RecordNotificationFailureData {
  status: NotificationStatus;
  retry_count: number;
  last_error: string;
  next_retry_at: Date | null;
}

export class NotificationRepository {
  constructor(private readonly db: Pool) {}

  async create(
    data: CreateNotificationRecord,
    executor: DbExecutor = this.db,
  ): Promise<Notification> {
    if (data.payment_id) {
      const result = await executor.query<Notification>(
        `
          INSERT INTO notifications (
            user_id, payment_id,
            payment_reference, event_type,
            channel, recipient, subject,
            message, failure_reason,
            max_retries, metadata
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)
          ON CONFLICT (payment_id, event_type, channel)
            WHERE payment_id IS NOT NULL
          DO NOTHING
          RETURNING ${NOTIFICATION_COLUMNS}
        `,
        [
          data.user_id, data.payment_id,
          data.payment_reference, data.event_type,
          data.channel, data.recipient,
          data.subject, data.message,
          data.failure_reason, data.max_retries,
          JSON.stringify(data.metadata),
        ],
      );

      if (result.rows[0]) {
        return result.rows[0];
      }

      const existing = await this.findByPaymentEventAndChannel(
        data.payment_id,
        data.event_type,
        data.channel,
        executor,
      );
      if (existing) {
        return existing;
      }

      throw new Error('Failed to create or fetch notification');
    }

    const result = await executor.query<Notification>(
      `
        INSERT INTO notifications (
          user_id, payment_id,
          payment_reference, event_type,
          channel, recipient, subject,
          message, failure_reason,
          max_retries, metadata
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)
        RETURNING ${NOTIFICATION_COLUMNS}
      `,
      [
        data.user_id, data.payment_id,
        data.payment_reference, data.event_type,
        data.channel, data.recipient,
        data.subject, data.message,
        data.failure_reason, data.max_retries,
        JSON.stringify(data.metadata),
      ],
    );

    const notification = result.rows[0];
    if (!notification) {
      throw new Error('Failed to create notification');
    }

    return notification;
  }

  async findById(
    id: string,
    executor: DbExecutor = this.db,
  ): Promise<Notification | null> {
    const result = await executor.query<Notification>(
      `
        SELECT ${NOTIFICATION_COLUMNS}
        FROM notifications
        WHERE id = $1
        LIMIT 1
      `,
      [id],
    );

    return result.rows[0] ?? null;
  }

  async listByUserId(
    userId: string,
    filter: ListUserNotificationsFilter,
    executor: DbExecutor = this.db,
  ): Promise<Notification[]> {
    const result = await executor.query<Notification>(
      `
        SELECT ${NOTIFICATION_COLUMNS}
        FROM notifications
        WHERE user_id = $1
          AND ($2::text IS NULL OR channel = $2)
          AND ($3::text IS NULL OR status = $3)
        ORDER BY created_at DESC
        LIMIT $4 OFFSET $5
      `,
      [
        userId,
        filter.channel ?? null,
        filter.status ?? null,
        filter.limit,
        filter.offset,
      ],
    );

    return result.rows;
  }

  async findByPaymentEvent(
    paymentId: string,
    eventType: NotificationEventType,
    executor: DbExecutor = this.db,
  ): Promise<Notification[]> {
    const result = await executor.query<Notification>(
      `
        SELECT ${NOTIFICATION_COLUMNS}
        FROM notifications
        WHERE payment_id = $1 AND event_type = $2
        ORDER BY created_at ASC
      `,
      [paymentId, eventType],
    );

    return result.rows;
  }

  async findByPaymentEventAndChannel(
    paymentId: string,
    eventType: NotificationEventType,
    channel: NotificationChannel,
    executor: DbExecutor = this.db,
  ): Promise<Notification | null> {
    const result = await executor.query<Notification>(
      `
        SELECT ${NOTIFICATION_COLUMNS}
        FROM notifications
        WHERE payment_id = $1 AND event_type = $2 AND channel = $3
        LIMIT 1
      `,
      [paymentId, eventType, channel],
    );

    return result.rows[0] ?? null;
  }

  async listUndelivered(
    limit: number,
    offset: number,
    executor: DbExecutor = this.db,
  ): Promise<Notification[]> {
    const result = await executor.query<Notification>(
      `
        SELECT ${NOTIFICATION_COLUMNS}
        FROM notifications
        WHERE status = $1
        ORDER BY updated_at DESC
        LIMIT $2 OFFSET $3
      `,
      [NotificationStatus.Undelivered, limit, offset],
    );

    return result.rows;
  }

  async markSent(
    id: string,
    retryCount: number,
    executor: DbExecutor = this.db,
  ): Promise<Notification | null> {
    const result = await executor.query<Notification>(
      `
        UPDATE notifications
        SET
          status = $2,
          retry_count = $3,
          last_error = NULL,
          next_retry_at = NULL,
          sent_at = now(),
          updated_at = now()
        WHERE id = $1
        RETURNING ${NOTIFICATION_COLUMNS}
      `,
      [id, NotificationStatus.Sent, retryCount],
    );

    return result.rows[0] ?? null;
  }

  async recordFailure(
    id: string,
    data: RecordNotificationFailureData,
    executor: DbExecutor = this.db,
  ): Promise<Notification | null> {
    const result = await executor.query<Notification>(
      `
        UPDATE notifications
        SET
          status = $2,
          retry_count = $3,
          last_error = $4,
          next_retry_at = $5,
          updated_at = now()
        WHERE id = $1
        RETURNING ${NOTIFICATION_COLUMNS}
      `,
      [
        id,
        data.status,
        data.retry_count,
        data.last_error,
        data.next_retry_at,
      ],
    );

    return result.rows[0] ?? null;
  }
}