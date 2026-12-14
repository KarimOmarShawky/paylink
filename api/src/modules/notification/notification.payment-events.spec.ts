import { describe, expect, it, jest } from '@jest/globals';
import { PaymentNotificationStatus } from './notification.model';
import {
  createPaymentNotificationSubscriber,
  PaymentEventBus,
  PaymentSnapshotLike,
  publishPaymentSettledFromPayment,
  toPaymentSettledEvent,
} from './notification.payment-events';

const payment: PaymentSnapshotLike = {
  id: '44444444-4444-4444-8444-444444444444',
  reference: 'pay_123',
  user_id: '11111111-1111-4111-8111-111111111111',
  status: 'completed',
  amount: '352.50',
  biller_code: 'electroco',
  failure_reason: null,
};

describe('payment notification events (FR-22/FR-23)', () => {
  it('maps completed, failed, refunded and rejected payments to events', () => {
    expect(toPaymentSettledEvent(payment)).toMatchObject({
      status: PaymentNotificationStatus.Completed,
      paymentReference: 'pay_123',
      amount: '352.50',
      billerName: 'electroco',
    });

    // settleOutcome clears failure_reason when it moves failed -> refunded,
    // so the failure notification needs the fallback clear reason.
    expect(
      toPaymentSettledEvent({ ...payment, status: 'refunded' }),
    ).toMatchObject({
      status: PaymentNotificationStatus.Failed,
      failureReason: expect.stringContaining('released to your wallet'),
    });

    expect(
      toPaymentSettledEvent({
        ...payment,
        status: 'rejected',
        failure_reason: 'Daily limit exceeded',
      }),
    ).toMatchObject({
      status: PaymentNotificationStatus.Rejected,
      failureReason: 'Daily limit exceeded',
    });
  });

  it('does not notify for non-terminal states, including unknown (FR-13)', async () => {
    const bus = new PaymentEventBus();
    const subscriber = { onPaymentSettled: jest.fn(async () => undefined) };
    bus.subscribe(subscriber);

    for (const status of [
      'initiated',
      'funds_held',
      'sent_to_biller',
      'unknown',
    ]) {
      await expect(
        publishPaymentSettledFromPayment({ ...payment, status }, bus),
      ).resolves.toBe(false);
    }
    expect(subscriber.onPaymentSettled).not.toHaveBeenCalled();
  });

  it('publishes through the bus to the notification subscriber', async () => {
    const notifyPaymentResult = jest.fn(async () => ({}));
    const bus = new PaymentEventBus();
    bus.subscribe(createPaymentNotificationSubscriber({ notifyPaymentResult }));

    await expect(
      publishPaymentSettledFromPayment(payment, bus),
    ).resolves.toBe(true);

    expect(notifyPaymentResult).toHaveBeenCalledTimes(1);
    expect(notifyPaymentResult).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: payment.user_id,
        paymentId: payment.id,
        paymentReference: 'pay_123',
        status: PaymentNotificationStatus.Completed,
      }),
    );
  });

  it('never throws when notification dispatch fails, so the payment still completes (hard case 5)', async () => {
    const bus = new PaymentEventBus();
    bus.subscribe(
      createPaymentNotificationSubscriber({
        notifyPaymentResult: async () => {
          throw new Error('SMS provider is down');
        },
      }),
    );
    bus.subscribe({
      onPaymentSettled: async () => {
        throw new Error('broken subscriber');
      },
    });

    await expect(
      publishPaymentSettledFromPayment(
        { ...payment, status: 'failed', failure_reason: 'Biller refused' },
        bus,
      ),
    ).resolves.toBe(true);
  });

  it('unsubscribe stops delivery', async () => {
    const bus = new PaymentEventBus();
    const subscriber = { onPaymentSettled: jest.fn(async () => undefined) };
    const unsubscribe = bus.subscribe(subscriber);
    unsubscribe();

    await publishPaymentSettledFromPayment(payment, bus);
    expect(subscriber.onPaymentSettled).not.toHaveBeenCalled();
    expect(bus.subscriberCount).toBe(0);
  });
});
