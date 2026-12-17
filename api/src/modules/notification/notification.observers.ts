import { logger } from '../../lib/logger/logger';
import { NotificationDTO } from './notification.dto';
import {
  Notification,
  NotificationChannel,
  NotificationConfig,
  NotificationEventType,
  NotificationStatus,
  PaymentNotificationStatus,
} from './notification.model';
import { NotificationRepository } from './notification.repo';

export interface NotificationPayload {
  recipient: string;
  subject?: string;
  message: string;
  metadata?: Record<string, unknown>;
}

export interface NotificationChannelProvider {
  send(payload: NotificationPayload): Promise<void>;
}

export interface NotificationProviders {
  sms: NotificationChannelProvider;
  push: NotificationChannelProvider;
  email: NotificationChannelProvider;
}

export type SleepFn = (ms: number) => Promise<void>;

export interface PaymentNotificationEvent {
  userId: string;
  paymentId: string | null;
  paymentReference: string | null;
  status: PaymentNotificationStatus;
  eventType: NotificationEventType;
  subject: string;
  message: string;
  failureReason: string | null;
  recipients: {
    sms: string;
    push: string;
    email: string;
  };
  metadata: Record<string, unknown>;
}

export interface PaymentNotificationObserver {
  readonly channel: NotificationChannel;
  onPaymentCompleted(
    event: PaymentNotificationEvent,
  ): Promise<NotificationDTO | null>;
  onPaymentFailed(
    event: PaymentNotificationEvent,
  ): Promise<NotificationDTO | null>;
  onPaymentRejected(
    event: PaymentNotificationEvent,
  ): Promise<NotificationDTO | null>;
  update(
    event: PaymentNotificationEvent,
    warnings: string[],
  ): Promise<NotificationDTO | null>;
}

export interface PaymentNotificationSubject {
  registerObserver(observer: PaymentNotificationObserver): void;
  unregisterObserver(
    observerOrChannel: PaymentNotificationObserver | NotificationChannel,
  ): void;
  getObservers(): readonly PaymentNotificationObserver[];
  notifyObservers(event: PaymentNotificationEvent): Promise<{
    results: Map<NotificationChannel, NotificationDTO | null>;
    warnings: string[];
  }>;
}

export function extractNotificationErrorMessage(err: unknown): string {
  if (err instanceof Error && err.message.trim().length > 0) {
    return err.message;
  }
  return 'Unknown notification delivery error';
}

export function toNotificationDTO(notification: Notification): NotificationDTO {
  return {
    id: notification.id,
    userId: notification.user_id,
    paymentId: notification.payment_id,
    paymentReference: notification.payment_reference,
    eventType: notification.event_type,
    channel: notification.channel,
    recipient: notification.recipient,
    subject: notification.subject,
    message: notification.message,
    failureReason: notification.failure_reason,
    status: notification.status,
    retryCount: notification.retry_count,
    maxRetries: notification.max_retries,
    lastError: notification.last_error,
    metadata: notification.metadata,
    sentAt: notification.sent_at,
    nextRetryAt: notification.next_retry_at,
    createdAt: notification.created_at,
    updatedAt: notification.updated_at,
  };
}

export class NotificationRetryPolicy {
  constructor(
    private readonly notificationRepository: NotificationRepository,
    private readonly providers: NotificationProviders,
    private readonly config: NotificationConfig,
    private readonly sleep: SleepFn,
  ) {}

  supportsRetry(channel: NotificationChannel): boolean {
    return (
      channel === NotificationChannel.Sms ||
      channel === NotificationChannel.Email
    );
  }

  getMaxRetriesForChannel(channel: NotificationChannel): number {
    return this.supportsRetry(channel) ? this.config.maxRetries : 0;
  }

  private async attemptSend(
    notification: Notification,
  ): Promise<{ ok: true } | { ok: false; error: string }> {
    const provider = this.providers[notification.channel];
    try {
      await provider.send({
        recipient: notification.recipient,
        subject: notification.subject ?? undefined,
        message: notification.message,
        metadata: notification.metadata,
      });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: extractNotificationErrorMessage(err) };
    }
  }

  async deliverWithRetries(
    notification: Notification,
    skipInitialAttempt = false,
  ): Promise<Notification> {
    let current = notification;
    let retryCount = current.retry_count;
    let lastError = current.last_error ?? 'Delivery failed';

    if (!skipInitialAttempt) {
      const initialResult = await this.attemptSend(current);
      if (initialResult.ok) {
        const sent = await this.notificationRepository.markSent(
          current.id,
          retryCount,
        );
        return sent ?? current;
      }
      lastError = initialResult.error;
    }

    // Push notifications are not covered by the 3-retry rule.
    if (!this.supportsRetry(current.channel)) {
      const failed = await this.notificationRepository.recordFailure(
        current.id,
        {
          status: NotificationStatus.Failed,
          retry_count: retryCount,
          last_error: lastError,
          next_retry_at: null,
        },
      );

      logger.error('Push notification delivery failed', {
        notificationId: current.id,
        userId: current.user_id,
        error: lastError,
      });

      return failed ?? current;
    }

    while (retryCount < current.max_retries) {
      retryCount += 1;

      const scheduled = await this.notificationRepository.recordFailure(
        current.id,
        {
          status: NotificationStatus.Failed,
          retry_count: retryCount - 1,
          last_error: lastError,
          next_retry_at: new Date(Date.now() + this.config.retryDelayMs),
        },
      );
      if (scheduled) {
        current = scheduled;
      }

      if (this.config.retryDelayMs > 0) {
        await this.sleep(this.config.retryDelayMs);
      }

      const retryResult = await this.attemptSend(current);
      if (retryResult.ok) {
        const sent = await this.notificationRepository.markSent(
          current.id,
          retryCount,
        );
        logger.info('Notification delivered on retry', {
          notificationId: current.id,
          channel: current.channel,
          retryCount,
        });
        return sent ?? current;
      }

      lastError = retryResult.error;
    }

    const undelivered = await this.notificationRepository.recordFailure(
      current.id,
      {
        status: NotificationStatus.Undelivered,
        retry_count: retryCount,
        last_error: lastError,
        next_retry_at: null,
      },
    );

    logger.error('Notification marked as undelivered after exhausting retries', {
      notificationId: current.id,
      userId: current.user_id,
      channel: current.channel,
      retryCount,
      maxRetries: current.max_retries,
      error: lastError,
    });

    return undelivered ?? current;
  }
}

export abstract class BaseChannelNotificationObserver
  implements PaymentNotificationObserver
{
  abstract readonly channel: NotificationChannel;

  constructor(
    protected readonly notificationRepository: NotificationRepository,
    protected readonly retryPolicy: NotificationRetryPolicy,
  ) {}

  protected resolveRecipient(event: PaymentNotificationEvent): string {
    return event.recipients[this.channel];
  }

  protected async dispatch(
    event: PaymentNotificationEvent,
  ): Promise<NotificationDTO> {
    const created = await this.notificationRepository.create({
      user_id: event.userId,
      payment_id: event.paymentId,
      payment_reference: event.paymentReference,
      event_type: event.eventType,
      channel: this.channel,
      recipient: this.resolveRecipient(event),
      subject: event.subject,
      message: event.message,
      failure_reason: event.failureReason,
      max_retries: this.retryPolicy.getMaxRetriesForChannel(this.channel),
      metadata: event.metadata,
    });

    if (created.status !== NotificationStatus.Pending) {
      return toNotificationDTO(created);
    }

    const delivered = await this.retryPolicy.deliverWithRetries(created);
    return toNotificationDTO(delivered);
  }

  async onPaymentCompleted(
    event: PaymentNotificationEvent,
  ): Promise<NotificationDTO | null> {
    return this.dispatch(event);
  }

  async onPaymentFailed(
    event: PaymentNotificationEvent,
  ): Promise<NotificationDTO | null> {
    return this.dispatch(event);
  }

  async onPaymentRejected(
    event: PaymentNotificationEvent,
  ): Promise<NotificationDTO | null> {
    return this.dispatch(event);
  }

  async update(
    event: PaymentNotificationEvent,
    warnings: string[],
  ): Promise<NotificationDTO | null> {
    try {
      let delivered: NotificationDTO | null;
      switch (event.eventType) {
        case NotificationEventType.PaymentCompleted:
          delivered = await this.onPaymentCompleted(event);
          break;
        case NotificationEventType.PaymentRejected:
          delivered = await this.onPaymentRejected(event);
          break;
        case NotificationEventType.PaymentFailed:
        default:
          delivered = await this.onPaymentFailed(event);
          break;
      }

      if (
        delivered &&
        (delivered.status === NotificationStatus.Failed ||
          delivered.status === NotificationStatus.Undelivered)
      ) {
        warnings.push(
          `${this.channel.toUpperCase()} notification ended with status '${delivered.status}': ${delivered.lastError ?? 'unknown error'}`,
        );
      }

      return delivered;
    } catch (err) {
      const reason = extractNotificationErrorMessage(err);
      logger.error('Payment notification observer failed unexpectedly', {
        userId: event.userId,
        paymentId: event.paymentId,
        channel: this.channel,
        error: reason,
      });
      warnings.push(
        `${this.channel.toUpperCase()} notification could not be dispatched: ${reason}`,
      );
      // Provider failures are recorded as failed/undelivered above and do
      // not reach here. An unexpected dispatch/DB failure must propagate
      // so the Redis Streams entry stays pending for recovery instead of
      // being ACKed and lost.
      throw err;
    }
  }
}

export class SmsNotificationObserver extends BaseChannelNotificationObserver {
  readonly channel = NotificationChannel.Sms;
}

export class PushNotificationObserver extends BaseChannelNotificationObserver {
  readonly channel = NotificationChannel.Push;
}

export class EmailNotificationObserver extends BaseChannelNotificationObserver {
  readonly channel = NotificationChannel.Email;
}
