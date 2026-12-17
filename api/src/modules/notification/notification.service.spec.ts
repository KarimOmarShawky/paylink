import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  NotifyPaymentResultDTO,
  SendNotificationDTO,
} from './notification.dto';
import {
  Notification,
  NotificationChannel,
  NotificationEventType,
  NotificationStatus,
  PaymentNotificationStatus,
} from './notification.model';
import {
  CreateNotificationRecord,
  ListUserNotificationsFilter,
  RecordNotificationFailureData,
} from './notification.repo';
import {
  EmailNotificationObserver,
  NotificationChannelProvider,
  NotificationPayload,
  NotificationService,
  NotificationUserReader,
  PaymentNotificationEvent,
  PaymentNotificationObserver,
  PushNotificationObserver,
  SmsNotificationObserver,
} from './notification.service';

const customer = {
  id: '11111111-1111-4111-8111-111111111111',
  role: 'customer',
};
const otherCustomer = {
  id: '22222222-2222-4222-8222-222222222222',
  role: 'customer',
};
const supportUser = {
  id: '33333333-3333-4333-8333-333333333333',
  role: 'support',
};

const testUser = {
  id: customer.id,
  phone_number: '01001234567',
  email: 'nadia@example.com',
  full_name: 'Nadia Hassan',
};

class FakeNotificationRepo {
  notifications: Notification[] = [];
  failCreateChannels = new Set<NotificationChannel>();

  async create(data: CreateNotificationRecord): Promise<Notification> {
    if (this.failCreateChannels.has(data.channel)) {
      throw new Error('database unavailable');
    }
    if (data.payment_id) {
      const existing = this.notifications.find(
        (n) =>
          n.payment_id === data.payment_id &&
          n.event_type === data.event_type &&
          n.channel === data.channel,
      );
      if (existing) {
        return { ...existing };
      }
    }
    const now = new Date();
    const record: Notification = {
      id: `notif-${this.notifications.length + 1}`,
      ...data,
      status: NotificationStatus.Pending,
      retry_count: 0,
      last_error: null,
      sent_at: null,
      next_retry_at: null,
      created_at: now,
      updated_at: now,
    };
    this.notifications.push(record);
    return { ...record };
  }

  async findById(id: string): Promise<Notification | null> {
    const found = this.notifications.find((n) => n.id === id);
    return found ? { ...found } : null;
  }

  async listByUserId(
    userId: string,
    filter: ListUserNotificationsFilter,
  ): Promise<Notification[]> {
    return this.notifications
      .filter(
        (n) =>
          n.user_id === userId &&
          (!filter.channel || n.channel === filter.channel) &&
          (!filter.status || n.status === filter.status),
      )
      .slice(filter.offset, filter.offset + filter.limit)
      .map((n) => ({ ...n }));
  }

  async findByPaymentEvent(
    paymentId: string,
    eventType: NotificationEventType,
  ): Promise<Notification[]> {
    return this.notifications
      .filter((n) => n.payment_id === paymentId && n.event_type === eventType)
      .map((n) => ({ ...n }));
  }

  async listUndelivered(limit: number, offset: number): Promise<Notification[]> {
    return this.notifications
      .filter((n) => n.status === NotificationStatus.Undelivered)
      .slice(offset, offset + limit)
      .map((n) => ({ ...n }));
  }

  async markSent(id: string, retryCount: number): Promise<Notification | null> {
    const index = this.notifications.findIndex((n) => n.id === id);
    if (index === -1) {
      return null;
    }

    const updated: Notification = {
      ...this.notifications[index],
      status: NotificationStatus.Sent,
      retry_count: retryCount,
      last_error: null,
      next_retry_at: null,
      sent_at: new Date(),
      updated_at: new Date(),
    };
    this.notifications[index] = updated;
    return { ...updated };
  }

  async recordFailure(
    id: string,
    data: RecordNotificationFailureData,
  ): Promise<Notification | null> {
    const index = this.notifications.findIndex((n) => n.id === id);
    if (index === -1) {
      return null;
    }

    const updated: Notification = {
      ...this.notifications[index],
      status: data.status,
      retry_count: data.retry_count,
      last_error: data.last_error,
      next_retry_at: data.next_retry_at,
      updated_at: new Date(),
    };
    this.notifications[index] = updated;
    return { ...updated };
  }
}

class FakeUserRepo implements NotificationUserReader {
  users = [testUser];

  async findById(id: string) {
    return this.users.find((u) => u.id === id) ?? null;
  }
}

class StubProvider implements NotificationChannelProvider {
  calls: NotificationPayload[] = [];
  failCount = 0;
  alwaysFail = false;
  errorMessage = 'Provider unavailable';

  async send(payload: NotificationPayload): Promise<void> {
    this.calls.push(payload);
    if (this.alwaysFail) {
      throw new Error(this.errorMessage);
    }
    if (this.calls.length <= this.failCount) {
      throw new Error(this.errorMessage);
    }
  }
}

describe('NotificationService', () => {
  let notificationRepo: FakeNotificationRepo;
  let userRepo: FakeUserRepo;
  let smsProvider: StubProvider;
  let pushProvider: StubProvider;
  let emailProvider: StubProvider;
  let sleepMock: jest.Mock<(ms: number) => Promise<void>>;
  let service: NotificationService;

  beforeEach(() => {
    notificationRepo = new FakeNotificationRepo();
    userRepo = new FakeUserRepo();
    smsProvider = new StubProvider();
    pushProvider = new StubProvider();
    emailProvider = new StubProvider();
    sleepMock = jest.fn(async () => undefined);

    service = new NotificationService(
      notificationRepo as never,
      userRepo,
      {
        sms: smsProvider,
        push: pushProvider,
        email: emailProvider,
      },
      { maxRetries: 3, retryDelayMs: 50 },
      sleepMock,
    );
  });

  it('sends both SMS and Push notifications when a payment completes (US-19)', async () => {
    const result = await service.notifyPaymentResult({
      userId: customer.id,
      paymentId: '44444444-4444-4444-8444-444444444444',
      paymentReference: 'PAY-1001',
      status: PaymentNotificationStatus.Completed,
      amount: '352.50',
      billerName: 'ElectroCo',
    });

    expect(result.eventType).toBe(NotificationEventType.PaymentCompleted);
    expect(result.warnings).toEqual([]);
    expect(result.sms).toMatchObject({
      channel: NotificationChannel.Sms,
      recipient: testUser.phone_number,
      status: NotificationStatus.Sent,
      retryCount: 0,
    });
    expect(result.push).toMatchObject({
      channel: NotificationChannel.Push,
      recipient: customer.id,
      status: NotificationStatus.Sent,
      retryCount: 0,
    });
    expect(smsProvider.calls).toHaveLength(1);
    expect(pushProvider.calls).toHaveLength(1);
    expect(smsProvider.calls[0].message).toContain('ElectroCo');
    expect(smsProvider.calls[0].message).toContain('352.50 EGP');
    expect(smsProvider.calls[0].message).toContain('completed successfully');
  });

  it('sends SMS and Push with a clear reason when a payment fails (US-19)', async () => {
    const result = await service.notifyPaymentResult({
      userId: customer.id,
      paymentId: '44444444-4444-4444-8444-444444444445',
      paymentReference: 'PAY-1002',
      status: PaymentNotificationStatus.Failed,
      amount: '150.00',
      billerName: 'AquaCo',
      failureReason: 'Biller rejected amount above bill total',
    });

    expect(result.eventType).toBe(NotificationEventType.PaymentFailed);
    expect(result.sms).toMatchObject({
      channel: NotificationChannel.Sms,
      status: NotificationStatus.Sent,
      failureReason: 'Biller rejected amount above bill total',
    });
    expect(result.push).toMatchObject({
      channel: NotificationChannel.Push,
      status: NotificationStatus.Sent,
      failureReason: 'Biller rejected amount above bill total',
    });
    expect(smsProvider.calls[0].message).toContain(
      'Biller rejected amount above bill total',
    );
    expect(pushProvider.calls[0].message).toContain(
      'Biller rejected amount above bill total',
    );
  });

  it('does not throw or block payment when the SMS provider is down (US-19)', async () => {
    smsProvider.alwaysFail = true;
    smsProvider.errorMessage = 'SMS gateway timeout';

    const result = await service.notifyPaymentResult({
      userId: customer.id,
      paymentReference: 'PAY-1003',
      status: PaymentNotificationStatus.Completed,
      amount: '100.00',
      billerName: 'ElectroCo',
    });

    // Payment notification call resolves cleanly even though SMS failed completely.
    expect(result.sms).toMatchObject({
      channel: NotificationChannel.Sms,
      status: NotificationStatus.Undelivered,
      retryCount: 3,
      maxRetries: 3,
      lastError: 'SMS gateway timeout',
    });
    // Push still succeeds independently.
    expect(result.push).toMatchObject({
      channel: NotificationChannel.Push,
      status: NotificationStatus.Sent,
    });
    expect(result.warnings).toHaveLength(1);
    expect(smsProvider.calls).toHaveLength(4); // 1 initial + 3 retries
  });

  it('retries failed SMS up to 3 times and succeeds if a retry works (US-20)', async () => {
    smsProvider.failCount = 2; // initial fails, retry 1 fails, retry 2 succeeds

    const result = await service.sendNotification({
      userId: customer.id,
      channel: NotificationChannel.Sms,
      eventType: NotificationEventType.Generic,
      message: 'Your bill payment succeeded',
    });

    expect(result.status).toBe(NotificationStatus.Sent);
    expect(result.retryCount).toBe(2);
    expect(result.maxRetries).toBe(3);
    expect(result.lastError).toBeNull();
    expect(smsProvider.calls).toHaveLength(3);
    expect(sleepMock).toHaveBeenCalledTimes(2);
    expect(sleepMock).toHaveBeenCalledWith(50);
  });

  it('retries failed email up to 3 times and marks it undelivered when all retries fail (US-20)', async () => {
    emailProvider.alwaysFail = true;
    emailProvider.errorMessage = 'SMTP 503 unavailable';

    const result = await service.sendNotification({
      userId: customer.id,
      channel: NotificationChannel.Email,
      eventType: NotificationEventType.PaymentCompleted,
      subject: 'PayLink Receipt',
      message: 'Receipt for PAY-1004',
    });

    expect(result.recipient).toBe(testUser.email);
    expect(result.status).toBe(NotificationStatus.Undelivered);
    expect(result.retryCount).toBe(3);
    expect(result.maxRetries).toBe(3);
    expect(result.lastError).toBe('SMTP 503 unavailable');
    expect(emailProvider.calls).toHaveLength(4); // 1 initial + 3 retries
    expect(sleepMock).toHaveBeenCalledTimes(3);

    const undelivered = await service.listUndelivered({ limit: 50, offset: 0 });
    expect(undelivered).toHaveLength(1);
    expect(undelivered[0].id).toBe(result.id);
  });

  it('does not retry failed push notifications (marks failed after 1 attempt)', async () => {
    pushProvider.alwaysFail = true;
    pushProvider.errorMessage = 'FCM token invalid';

    const result = await service.sendNotification({
      userId: customer.id,
      channel: NotificationChannel.Push,
      eventType: NotificationEventType.Generic,
      message: 'Push message',
    });

    expect(result.status).toBe(NotificationStatus.Failed);
    expect(result.retryCount).toBe(0);
    expect(result.maxRetries).toBe(0);
    expect(result.lastError).toBe('FCM token invalid');
    expect(pushProvider.calls).toHaveLength(1);
    expect(sleepMock).not.toHaveBeenCalled();
  });

  it('applies configurable retry count and delay from config (NFR-9)', async () => {
    const customService = new NotificationService(
      notificationRepo as never,
      userRepo,
      {
        sms: smsProvider,
        push: pushProvider,
        email: emailProvider,
      },
      { maxRetries: 1, retryDelayMs: 25 },
      sleepMock,
    );

    smsProvider.alwaysFail = true;

    const result = await customService.sendNotification({
      userId: customer.id,
      channel: NotificationChannel.Sms,
      eventType: NotificationEventType.Generic,
      message: 'Configurable retry test',
    });

    expect(result.status).toBe(NotificationStatus.Undelivered);
    expect(result.retryCount).toBe(1);
    expect(result.maxRetries).toBe(1);
    expect(smsProvider.calls).toHaveLength(2); // 1 initial + 1 configured retry
    expect(sleepMock).toHaveBeenCalledTimes(1);
    expect(sleepMock).toHaveBeenCalledWith(25);
  });

  it('supports manual retry for a failed SMS/email notification and rejects invalid retries', async () => {
    const queued = await notificationRepo.create({
      user_id: customer.id,
      payment_id: null,
      payment_reference: null,
      event_type: NotificationEventType.Generic,
      channel: NotificationChannel.Email,
      recipient: testUser.email,
      subject: 'Retry test',
      message: 'Pending email',
      failure_reason: null,
      max_retries: 3,
      metadata: {},
    });

    await notificationRepo.recordFailure(queued.id, {
      status: NotificationStatus.Failed,
      retry_count: 1,
      last_error: 'Temporary SMTP error',
      next_retry_at: new Date(),
    });

    const retried = await service.retryNotification(queued.id);
    expect(retried.status).toBe(NotificationStatus.Sent);
    expect(retried.retryCount).toBe(2);
    expect(emailProvider.calls).toHaveLength(1);

    // Already sent -> 409
    await expect(service.retryNotification(queued.id)).rejects.toMatchObject({
      statusCode: 409,
    });

    // Missing -> 404
    await expect(service.retryNotification('missing-id')).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it('enforces read access for user notifications (owner or support/admin only)', async () => {
    await service.sendNotification({
      userId: customer.id,
      channel: NotificationChannel.Sms,
      eventType: NotificationEventType.Generic,
      message: 'Hello customer',
    });

    const ownerList = await service.listUserNotifications(
      customer,
      customer.id,
      { limit: 50, offset: 0 },
    );
    expect(ownerList).toHaveLength(1);

    const supportList = await service.listUserNotifications(
      supportUser,
      customer.id,
      { limit: 50, offset: 0 },
    );
    expect(supportList).toHaveLength(1);

    await expect(
      service.listUserNotifications(otherCustomer, customer.id, {
        limit: 50,
        offset: 0,
      }),
    ).rejects.toMatchObject({ statusCode: 403 });

    await expect(
      service.getNotificationById(otherCustomer, ownerList[0].id),
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it('validates DTO inputs cleanly', () => {
    expect(
      NotifyPaymentResultDTO.safeParse({
        userId: customer.id,
        status: PaymentNotificationStatus.Failed,
      }).success,
    ).toBe(false);

    expect(
      NotifyPaymentResultDTO.safeParse({
        userId: customer.id,
        status: PaymentNotificationStatus.Failed,
        failureReason: 'Insufficient funds',
      }).success,
    ).toBe(true);

    expect(
      SendNotificationDTO.safeParse({
        userId: customer.id,
        channel: NotificationChannel.Sms,
        message: '   ',
      }).success,
    ).toBe(false);
  });

  it('registers SMS, Push, and Email observers by default and dispatches to all channels on payment events', async () => {
    const observers = service.getObservers();
    expect(observers).toHaveLength(3);
    expect(observers[0]).toBeInstanceOf(SmsNotificationObserver);
    expect(observers[1]).toBeInstanceOf(PushNotificationObserver);
    expect(observers[2]).toBeInstanceOf(EmailNotificationObserver);

    const completed = await service.notifyPaymentResult({
      userId: customer.id,
      paymentId: '44444444-4444-4444-8444-444444444446',
      paymentReference: 'PAY-OBS-1',
      status: PaymentNotificationStatus.Completed,
      amount: '250.00',
      billerName: 'ElectroCo',
    });

    expect(completed.sms?.status).toBe(NotificationStatus.Sent);
    expect(completed.push?.status).toBe(NotificationStatus.Sent);
    expect(completed.email).toMatchObject({
      channel: NotificationChannel.Email,
      recipient: testUser.email,
      status: NotificationStatus.Sent,
    });
    expect(emailProvider.calls).toHaveLength(1);
    expect(emailProvider.calls[0].subject).toBe('Payment Completed');

    const rejected = await service.notifyPaymentResult({
      userId: customer.id,
      paymentId: '44444444-4444-4444-8444-444444444447',
      paymentReference: 'PAY-OBS-2',
      status: PaymentNotificationStatus.Rejected,
      amount: '250.00',
      billerName: 'ElectroCo',
      failureReason: 'Daily limit exceeded',
    });

    expect(rejected.eventType).toBe(NotificationEventType.PaymentRejected);
    expect(rejected.sms?.failureReason).toBe('Daily limit exceeded');
    expect(rejected.push?.failureReason).toBe('Daily limit exceeded');
    expect(rejected.email?.failureReason).toBe('Daily limit exceeded');
  });

  it('supports unregistering and registering custom observers and retries email observer independently', async () => {
    service.unregisterObserver(NotificationChannel.Push);
    expect(service.getObservers().map((o) => o.channel)).toEqual([
      NotificationChannel.Sms,
      NotificationChannel.Email,
    ]);

    const observedEvents: PaymentNotificationEvent[] = [];
    const customObserver: PaymentNotificationObserver = {
      channel: NotificationChannel.Push,
      async onPaymentCompleted(event) {
        observedEvents.push(event);
        return null;
      },
      async onPaymentFailed(event) {
        observedEvents.push(event);
        return null;
      },
      async onPaymentRejected(event) {
        observedEvents.push(event);
        return null;
      },
      async update(event) {
        observedEvents.push(event);
        return null;
      },
    };
    service.registerObserver(customObserver);

    emailProvider.failCount = 2; // initial fails, retry 1 fails, retry 2 succeeds

    const result = await service.notifyPaymentResult({
      userId: customer.id,
      paymentReference: 'PAY-OBS-3',
      status: PaymentNotificationStatus.Failed,
      amount: '100.00',
      billerName: 'TopUpNet',
      failureReason: 'Biller timeout',
    });

    expect(observedEvents).toHaveLength(1);
    expect(observedEvents[0].eventType).toBe(
      NotificationEventType.PaymentFailed,
    );
    expect(result.sms?.status).toBe(NotificationStatus.Sent);
    expect(result.email).toMatchObject({
      channel: NotificationChannel.Email,
      status: NotificationStatus.Sent,
      retryCount: 2,
    });
    expect(emailProvider.calls).toHaveLength(3);
  });

  it('ignores a duplicate payment event instead of re-sending SMS/push (FR-22)', async () => {
    const data = {
      userId: customer.id,
      paymentId: '55555555-5555-4555-8555-555555555555',
      paymentReference: 'PAY-DUP-1',
      status: PaymentNotificationStatus.Completed,
      amount: '352.50',
      billerName: 'ElectroCo',
    };

    const first = await service.notifyPaymentResult(data);
    const second = await service.notifyPaymentResult(data);

    expect(first.sms?.status).toBe(NotificationStatus.Sent);
    expect(second.sms?.id).toBe(first.sms?.id);
    expect(second.push?.id).toBe(first.push?.id);
    expect(second.warnings[0]).toContain('Duplicate payment notification');
    expect(smsProvider.calls).toHaveLength(1);
    expect(pushProvider.calls).toHaveLength(1);
    expect(notificationRepo.notifications).toHaveLength(3);
  });

  it('redelivery after a partial dispatch fills only missing channels', async () => {
    const data = {
      userId: customer.id,
      paymentId: '66666666-6666-4666-8666-666666666666',
      paymentReference: 'PAY-PARTIAL-1',
      status: PaymentNotificationStatus.Completed,
      amount: '352.50',
      billerName: 'ElectroCo',
    };
    notificationRepo.failCreateChannels.add(NotificationChannel.Email);

    await expect(service.notifyPaymentResult(data)).rejects.toThrow(
      'database unavailable',
    );
    expect(notificationRepo.notifications).toHaveLength(2);
    expect(smsProvider.calls).toHaveLength(1);
    expect(pushProvider.calls).toHaveLength(1);

    notificationRepo.failCreateChannels.clear();
    const recovered = await service.notifyPaymentResult(data);

    expect(recovered.sms?.status).toBe(NotificationStatus.Sent);
    expect(recovered.push?.status).toBe(NotificationStatus.Sent);
    expect(recovered.email?.status).toBe(NotificationStatus.Sent);
    expect(notificationRepo.notifications).toHaveLength(3);
    expect(smsProvider.calls).toHaveLength(1);
    expect(pushProvider.calls).toHaveLength(1);
    expect(emailProvider.calls).toHaveLength(1);
  });
});
