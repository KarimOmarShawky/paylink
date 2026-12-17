import {
  appEventBus,
  EventBus,
  InMemoryEventBus,
  type PublishOptions,
} from '../../lib/events/event-bus';
import { logger } from '../../lib/logger/logger';
import type { NotifyPaymentResultDTOType } from './notification.dto';
import { PaymentNotificationStatus } from './notification.model';

/**
 * Payment-event hook for notifications (FR-22 / FR-23, Observer pattern).
 *
 * The notification module subscribes itself in notification.routes.ts
 * against the shared EventBus (Redis Streams in runtime, in-memory in tests).
 * PaymentsService invokes `publishPaymentSettledFromPayment` AFTER the DB
 * transaction commits (never inside it, so a notification or broker issue can
 * never roll back money or block payment responses -- hard case 5).
 *
 * The helper filters non-terminal states (initiated / funds_held /
 * sent_to_biller / unknown produce no event), maps refunded-after-failure
 * to a failure notification with a clear reason, and never throws.
 * Duplicate publishes for the same payment are de-duplicated in
 * NotificationService.notifyPaymentResult and enforced by a partial unique
 * index in 011_notification_dedupe_index.sql.
 */

export interface PaymentSettledEvent {
  userId: string;
  paymentId: string | null;
  paymentReference: string | null;
  status: PaymentNotificationStatus;
  amount?: string;
  billerName?: string;
  failureReason?: string;
}

/** Structural snapshot of a payment row; no import from the payments module. */
export interface PaymentSnapshotLike {
  id: string;
  reference: string;
  user_id: string;
  status: string;
  amount?: string;
  biller_code?: string;
  failure_reason?: string | null;
}

export interface PaymentEventSubscriber {
  onPaymentSettled(event: PaymentSettledEvent): Promise<void>;
}

export interface PaymentResultNotifier {
  notifyPaymentResult(data: NotifyPaymentResultDTOType): Promise<unknown>;
}

export function toPaymentSettledEvent(
  payment: PaymentSnapshotLike,
): PaymentSettledEvent | null {
  const base = {
    userId: payment.user_id,
    paymentId: payment.id,
    paymentReference: payment.reference,
    amount: payment.amount,
    billerName: payment.biller_code,
  };

  switch (payment.status) {
    case PaymentNotificationStatus.Completed:
      return { ...base, status: PaymentNotificationStatus.Completed };
    case PaymentNotificationStatus.Failed:
    // settleOutcome moves failed -> refunded immediately and clears
    // failure_reason, so a refunded payment still owes the customer the
    // failure SMS/push (FR-22, hard case 3).
    case 'refunded':
      return {
        ...base,
        status: PaymentNotificationStatus.Failed,
        failureReason:
          payment.failure_reason?.trim() ||
          'Biller refused the payment; the held amount was released to your wallet',
      };
    case PaymentNotificationStatus.Rejected:
      return {
        ...base,
        status: PaymentNotificationStatus.Rejected,
        failureReason:
          payment.failure_reason?.trim() || 'Payment was rejected',
      };
    default:
      // initiated / funds_held / sent_to_biller / unknown: not settled,
      // the customer is not notified yet (Unknown is never final, FR-13).
      return null;
  }
}

export const PAYMENT_EVENT_TOPICS = {
  [PaymentNotificationStatus.Completed]: 'PaymentCompleted',
  [PaymentNotificationStatus.Failed]: 'PaymentFailed',
  [PaymentNotificationStatus.Rejected]: 'PaymentRejected',
} as const;

const ALL_PAYMENT_TOPICS = Object.values(PAYMENT_EVENT_TOPICS);

/**
 * Observer subject backed by the shared EventBus (Redis Streams in runtime,
 * in-memory in tests). Subscribers are isolated and publish never throws.
 */
export class PaymentEventBus {
  private readonly unsubscribers = new Map<
    PaymentEventSubscriber,
    () => void
  >();

  constructor(private readonly bus: EventBus = new InMemoryEventBus()) {}

  subscribe(subscriber: PaymentEventSubscriber): () => void {
    const existing = this.unsubscribers.get(subscriber);
    if (existing) {
      return existing;
    }

    const topicUnsubs = ALL_PAYMENT_TOPICS.map((topic) =>
      this.bus.subscribe<PaymentSettledEvent>(topic, (event) =>
        subscriber.onPaymentSettled(event),
      ),
    );

    const unsubscribe = () => {
      for (const unsub of topicUnsubs) {
        unsub();
      }
      this.unsubscribers.delete(subscriber);
    };

    this.unsubscribers.set(subscriber, unsubscribe);
    return unsubscribe;
  }

  get subscriberCount(): number {
    return this.unsubscribers.size;
  }

  // Default publish never throws (hard case 5: a broker problem must
  // not fail a settled payment). A durable publish is for callers
  // that own a recovery record (reconciliation resolutions): the
  // failure is thrown so they do not mark the notification sent and
  // can retry it, and Redis fallback dispatch does not hide it.
  async publishPaymentSettled(
    event: PaymentSettledEvent,
    options?: PublishOptions,
  ): Promise<void> {
    const topic = PAYMENT_EVENT_TOPICS[event.status];
    try {
      await this.bus.publish(topic, event, options);
    } catch (err) {
      logger.error('Failed to publish payment settled event', {
        topic,
        paymentReference: event.paymentReference,
        status: event.status,
        error: err instanceof Error ? err.message : String(err),
      });
      if (options?.durable) {
        throw err;
      }
    }
  }
}

/** Process-wide bus; notification.routes.ts subscribes the notifier to it. */
export const paymentEvents = new PaymentEventBus(appEventBus);

export function createPaymentNotificationSubscriber(
  notifier: PaymentResultNotifier,
): PaymentEventSubscriber {
  return {
    async onPaymentSettled(event: PaymentSettledEvent): Promise<void> {
      try {
        await notifier.notifyPaymentResult({
          userId: event.userId,
          paymentId: event.paymentId ?? undefined,
          paymentReference: event.paymentReference ?? undefined,
          status: event.status,
          amount: event.amount,
          billerName: event.billerName,
          failureReason: event.failureReason,
        });
      } catch (err) {
        // Hard case 5 is protected at the publish boundary: the payment
        // has already settled and publishPaymentSettled never throws.
        // Here the failure must propagate to the Redis consumer so the
        // entry stays pending for XAUTOCLAIM recovery instead of being
        // ACKed and lost. Provider failures recorded as undelivered do
        // not throw and are ACKed normally.
        logger.error('Payment notification dispatch failed', {
          paymentReference: event.paymentReference,
          status: event.status,
          error: err instanceof Error ? err.message : String(err),
        });
        throw err;
      }
    },
  };
}

/**
 * The exact hook the payments module calls after settling. Returns true
 * when an event was published, false for non-terminal states. Never
 * throws unless options.durable is set, in which case a publish
 * failure is thrown to the caller that owns notification recovery.
 */
export async function publishPaymentSettledFromPayment(
  payment: PaymentSnapshotLike,
  bus: PaymentEventBus = paymentEvents,
  options?: PublishOptions,
): Promise<boolean> {
  const event = toPaymentSettledEvent(payment);
  if (!event) {
    return false;
  }
  await bus.publishPaymentSettled(event, options);
  return true;
}
