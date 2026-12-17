import type { AuthenticatedUser } from '../../lib/auth/auth.middleware';
import { env } from '../../lib/config/env';
import { AppError } from '../../lib/error/error';
import { logger } from '../../lib/logger/logger';
import { User } from '../user/user.model';
import {
  ListNotificationsQueryDTOType,
  NotificationDTO,
  NotifyPaymentResultDTOType,
  PaymentNotificationResultDTO,
  SendNotificationDTOType,
  UndeliveredQueryDTOType,
} from './notification.dto';
import {
  NotificationChannel,
  NotificationConfig,
  NotificationEventType,
  NotificationStatus,
  PaymentNotificationStatus,
} from './notification.model';
import {
  EmailNotificationObserver,
  NotificationChannelProvider,
  NotificationPayload,
  NotificationProviders,
  NotificationRetryPolicy,
  PaymentNotificationEvent,
  PaymentNotificationObserver,
  PaymentNotificationSubject,
  PushNotificationObserver,
  SleepFn,
  SmsNotificationObserver,
  toNotificationDTO,
} from './notification.observers';
import { NotificationRepository } from './notification.repo';

export {
  BaseChannelNotificationObserver,
  EmailNotificationObserver,
  NotificationRetryPolicy,
  PushNotificationObserver,
  SmsNotificationObserver,
} from './notification.observers';
export type {
  NotificationChannelProvider,
  NotificationPayload,
  NotificationProviders,
  PaymentNotificationEvent,
  PaymentNotificationObserver,
  PaymentNotificationSubject,
  SleepFn,
} from './notification.observers';

export interface NotificationUserReader {
  findById(
    id: string,
  ): Promise<Pick<User, 'id' | 'phone_number' | 'email' | 'full_name'> | null>;
}

class DefaultChannelProvider implements NotificationChannelProvider {
  constructor(
    private readonly channel: NotificationChannel,
    private readonly enabled: boolean,
  ) {}

  async send(payload: NotificationPayload): Promise<void> {
    if (!this.enabled) {
      throw new Error(`${this.channel.toUpperCase()} provider is unavailable`);
    }

    logger.info('Notification dispatched by channel provider', {
      channel: this.channel,
      recipient: payload.recipient,
      subject: payload.subject ?? null,
    });
  }
}

function createDefaultProviders(): NotificationProviders {
  return {
    sms: new DefaultChannelProvider(
      NotificationChannel.Sms,
      env.notification.smsProviderEnabled,
    ),
    push: new DefaultChannelProvider(
      NotificationChannel.Push,
      env.notification.pushProviderEnabled,
    ),
    email: new DefaultChannelProvider(
      NotificationChannel.Email,
      env.notification.emailProviderEnabled,
    ),
  };
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export class NotificationService implements PaymentNotificationSubject {
  private readonly providers: NotificationProviders;
  private readonly config: NotificationConfig;
  private readonly retryPolicy: NotificationRetryPolicy;
  private observers: PaymentNotificationObserver[];

  constructor(
    private readonly notificationRepository: NotificationRepository,
    private readonly userRepository: NotificationUserReader,
    providers?: Partial<NotificationProviders>,
    config?: Partial<NotificationConfig>,
    sleep: SleepFn = defaultSleep,
    observers?: PaymentNotificationObserver[],
  ) {
    const defaultProviders = createDefaultProviders();
    this.providers = {
      sms: providers?.sms ?? defaultProviders.sms,
      push: providers?.push ?? defaultProviders.push,
      email: providers?.email ?? defaultProviders.email,
    };

    const maxRetries = config?.maxRetries ?? env.notification.maxRetries;
    const retryDelayMs = config?.retryDelayMs ?? env.notification.retryDelayMs;

    if (!Number.isInteger(maxRetries) || maxRetries < 0) {
      throw new AppError(
        'Notification maxRetries must be a non-negative integer',
        500,
      );
    }

    if (!Number.isInteger(retryDelayMs) || retryDelayMs < 0) {
      throw new AppError(
        'Notification retryDelayMs must be a non-negative integer',
        500,
      );
    }

    this.config = { maxRetries, retryDelayMs };
    this.retryPolicy = new NotificationRetryPolicy(
      this.notificationRepository,
      this.providers,
      this.config,
      sleep,
    );

    this.observers = observers
      ? [...observers]
      : [
          new SmsNotificationObserver(
            this.notificationRepository,
            this.retryPolicy,
          ),
          new PushNotificationObserver(
            this.notificationRepository,
            this.retryPolicy,
          ),
          new EmailNotificationObserver(
            this.notificationRepository,
            this.retryPolicy,
          ),
        ];
  }

  registerObserver(observer: PaymentNotificationObserver): void {
    const alreadyRegistered = this.observers.some(
      (existing) => existing === observer || existing.channel === observer.channel,
    );
    if (!alreadyRegistered) {
      this.observers.push(observer);
    }
  }

  unregisterObserver(
    observerOrChannel: PaymentNotificationObserver | NotificationChannel,
  ): void {
    this.observers = this.observers.filter((existing) =>
      typeof observerOrChannel === 'string'
        ? existing.channel !== observerOrChannel
        : existing !== observerOrChannel,
    );
  }

  getObservers(): readonly PaymentNotificationObserver[] {
    return [...this.observers];
  }

  async notifyObservers(event: PaymentNotificationEvent): Promise<{
    results: Map<NotificationChannel, NotificationDTO | null>;
    warnings: string[];
  }> {
    const warnings: string[] = [];
    const results = new Map<NotificationChannel, NotificationDTO | null>();

    const settled = await Promise.allSettled(
      this.observers.map(async (observer) => {
        const result = await observer.update(event, warnings);
        results.set(observer.channel, result);
      }),
    );
    const failure = settled.find(
      (result): result is PromiseRejectedResult =>
        result.status === 'rejected',
    );
    if (failure) {
      // Other channels may already be recorded; a redelivered event fills
      // only the missing channels via the unique index in migration 011.
      throw failure.reason;
    }

    return { results, warnings };
  }

  private assertUserReadAccess(
    authUser: AuthenticatedUser,
    targetUserId: string,
  ): void {
    const isStaff = authUser.role === 'admin' || authUser.role === 'support';
    if (authUser.id !== targetUserId && !isStaff) {
      throw new AppError('You cannot access notifications for this user', 403);
    }
  }

  private resolveRecipient(
    channel: NotificationChannel,
    user: Pick<User, 'id' | 'phone_number' | 'email'>,
    explicitRecipient?: string,
  ): string {
    if (explicitRecipient) {
      return explicitRecipient;
    }

    switch (channel) {
      case NotificationChannel.Sms:
        return user.phone_number;
      case NotificationChannel.Email:
        return user.email;
      case NotificationChannel.Push:
        return user.id;
    }
  }

  private buildPaymentMessages(data: NotifyPaymentResultDTOType): {
    eventType: NotificationEventType;
    subject: string;
    message: string;
    failureReason: string | null;
  } {
    const billerSegment = data.billerName ? ` to ${data.billerName}` : '';
    const amountSegment = data.amount ? ` of ${data.amount} EGP` : '';
    const refSegment = data.paymentReference
      ? ` (Ref: ${data.paymentReference})`
      : '';

    if (data.status === PaymentNotificationStatus.Completed) {
      return {
        eventType: NotificationEventType.PaymentCompleted,
        subject: 'Payment Completed',
        message: `PayLink: Your payment${billerSegment}${amountSegment}${refSegment} has been completed successfully.`,
        failureReason: null,
      };
    }

    const reason = data.failureReason?.trim();
    if (!reason) {
      throw new AppError(
        'Failure reason is required when payment fails or is rejected',
        422,
      );
    }

    const isRejected = data.status === PaymentNotificationStatus.Rejected;
    return {
      eventType: isRejected
        ? NotificationEventType.PaymentRejected
        : NotificationEventType.PaymentFailed,
      subject: isRejected ? 'Payment Rejected' : 'Payment Failed',
      message: `PayLink: Your payment${billerSegment}${amountSegment}${refSegment} ${
        isRejected ? 'was rejected' : 'failed'
      }. Reason: ${reason}.`,
      failureReason: reason,
    };
  }

  async sendNotification(
    data: SendNotificationDTOType,
  ): Promise<NotificationDTO> {
    const user = await this.userRepository.findById(data.userId);
    if (!user) {
      throw new AppError('User not found', 404);
    }

    const recipient = this.resolveRecipient(data.channel, user, data.recipient);
    const created = await this.notificationRepository.create({
      user_id: data.userId,
      payment_id: data.paymentId ?? null,
      payment_reference: data.paymentReference ?? null,
      event_type: data.eventType,
      channel: data.channel,
      recipient,
      subject: data.subject ?? null,
      message: data.message,
      failure_reason: data.failureReason ?? null,
      max_retries: this.retryPolicy.getMaxRetriesForChannel(data.channel),
      metadata: data.metadata ?? {},
    });

    const delivered = await this.retryPolicy.deliverWithRetries(created);
    return toNotificationDTO(delivered);
  }

  // US-19: Dispatch payment completion/failure/rejection events to registered
  // channel observers (SMS, Push, Email) without ever blocking payment flow.
  async notifyPaymentResult(
    data: NotifyPaymentResultDTOType,
  ): Promise<PaymentNotificationResultDTO> {
    const content = this.buildPaymentMessages(data);

    // Duplicate payment events (repeated callback / idempotent replay /
    // hook called from two settle paths) must not re-send SMS/push: the
    // rows created by the first dispatch already cover every channel,
    // including undelivered ones, which stay retryable via the retry
    // endpoint instead of being duplicated here.
    if (data.paymentId) {
      const existing = await this.notificationRepository.findByPaymentEvent(
        data.paymentId,
        content.eventType,
      );
      const existingChannels = new Set(
        existing.map((notification) => notification.channel),
      );
      const allChannelsExist = [
        NotificationChannel.Sms,
        NotificationChannel.Push,
        NotificationChannel.Email,
      ].every((channel) => existingChannels.has(channel));
      if (allChannelsExist) {
        const byChannel = new Map(
          existing.map((notification) => [
            notification.channel,
            toNotificationDTO(notification),
          ]),
        );
        return {
          paymentId: data.paymentId,
          paymentReference: data.paymentReference ?? null,
          eventType: content.eventType,
          sms: byChannel.get(NotificationChannel.Sms) ?? null,
          push: byChannel.get(NotificationChannel.Push) ?? null,
          email: byChannel.get(NotificationChannel.Email) ?? null,
          warnings: [
            'Duplicate payment notification event ignored; notifications already exist for this payment',
          ],
        };
      }
    }
    const user = await this.userRepository.findById(data.userId);
    if (!user) {
      throw new AppError('User not found', 404);
    }

    const event: PaymentNotificationEvent = {
      userId: data.userId,
      paymentId: data.paymentId ?? null,
      paymentReference: data.paymentReference ?? null,
      status: data.status,
      eventType: content.eventType,
      subject: content.subject,
      message: content.message,
      failureReason: content.failureReason,
      recipients: {
        sms: data.phoneNumber ?? user.phone_number,
        push: data.pushToken ?? user.id,
        email: data.email ?? user.email,
      },
      metadata: {
        paymentStatus: data.status,
        ...(data.amount !== undefined && { amount: data.amount }),
        ...(data.billerName !== undefined && { billerName: data.billerName }),
      },
    };

    const { results, warnings } = await this.notifyObservers(event);

    return {
      paymentId: event.paymentId,
      paymentReference: event.paymentReference,
      eventType: event.eventType,
      sms: results.get(NotificationChannel.Sms) ?? null,
      push: results.get(NotificationChannel.Push) ?? null,
      email: results.get(NotificationChannel.Email) ?? null,
      warnings,
    };
  }

  async retryNotification(id: string): Promise<NotificationDTO> {
    const existing = await this.notificationRepository.findById(id);
    if (!existing) {
      throw new AppError('Notification not found', 404);
    }

    if (existing.status === NotificationStatus.Sent) {
      throw new AppError('Notification has already been delivered', 409);
    }

    if (!this.retryPolicy.supportsRetry(existing.channel)) {
      throw new AppError(
        'Retry policy applies only to SMS and email notifications',
        422,
      );
    }

    if (
      existing.status === NotificationStatus.Undelivered ||
      existing.retry_count >= existing.max_retries
    ) {
      throw new AppError(
        'Notification has exhausted all retry attempts and is marked undelivered',
        422,
      );
    }

    const updated = await this.retryPolicy.deliverWithRetries(existing, true);
    return toNotificationDTO(updated);
  }

  async listUserNotifications(
    authUser: AuthenticatedUser,
    userId: string,
    query: ListNotificationsQueryDTOType,
  ): Promise<NotificationDTO[]> {
    this.assertUserReadAccess(authUser, userId);

    const notifications = await this.notificationRepository.listByUserId(
      userId,
      {
        limit: query.limit,
        offset: query.offset,
        channel: query.channel,
        status: query.status,
      },
    );

    return notifications.map((notification) => toNotificationDTO(notification));
  }

  async listUndelivered(
    query: UndeliveredQueryDTOType,
  ): Promise<NotificationDTO[]> {
    const notifications = await this.notificationRepository.listUndelivered(
      query.limit,
      query.offset,
    );

    return notifications.map((notification) => toNotificationDTO(notification));
  }

  async getNotificationById(
    authUser: AuthenticatedUser,
    id: string,
  ): Promise<NotificationDTO> {
    const notification = await this.notificationRepository.findById(id);
    if (!notification) {
      throw new AppError('Notification not found', 404);
    }

    this.assertUserReadAccess(authUser, notification.user_id);
    return toNotificationDTO(notification);
  }
}
