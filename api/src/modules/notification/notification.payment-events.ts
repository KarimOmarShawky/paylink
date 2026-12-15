import { logger } from '../../lib/logger/logger';
import type { NotifyPaymentResultDTOType } from './notification.dto';
import { PaymentNotificationStatus } from './notification.model';

/**
 * Payment-event hook for notifications (FR-22 / FR-23, Observer pattern).
 *
 * The payments module is owned by other PRs, so this branch deliberately
 * does not edit it. Instead this file provides the subscriber interface and
 * an in-process event bus (the Observer subject). The notification module
 * subscribes itself in notification.routes.ts, which routes.ts already
 * imports, so the wiring is live as soon as the app starts.
 *
 * Remaining one-line hook for the payments owner (do it in the PR that
 * touches payments.service.ts, after the settle transaction commits --
 * never inside it, so a notification failure can never roll back money):
 *
 *   import { publishPaymentSettledFromPayment } from '../notification/notification.payment-events';
 *
 *   // createPayment, right before `return this.toDTO(settled.payment, ...)`:
 *   void publishPaymentSettledFromPayment(settled.payment);
 *
 *   // settleResolved, right before its `return this.toDTO(settled.payment, ...)`:
 *   void publishPaymentSettledFromPayment(settled.payment);
 *
 *   // createPayment rejected early return (`if (!held.shouldExecute)`):
 *   void publishPaymentSettledFromPayment(held.payment);
 *
 * The helper filters non-terminal states (initiated / funds_held /
 * sent_to_biller / unknown produce no event), maps refunded-after-failure
 * to a failure notification with a clear reason, and never throws, so the
 * payment result is unaffected when a provider is down (hard case 5).
 * Duplicate publishes for the same payment are de-duplicated in
 * NotificationService.notifyPaymentResult.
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

/** Observer subject: subscribers are isolated, publish never throws. */
export class PaymentEventBus {
  private readonly subscribers = new Set<PaymentEventSubscriber>();

  subscribe(subscriber: PaymentEventSubscriber): () => void {
    this.subscribers.add(subscriber);
    return () => {
      this.subscribers.delete(subscriber);
    };
  }

  get subscriberCount(): number {
    return this.subscribers.size;
  }

  async publishPaymentSettled(event: PaymentSettledEvent): Promise<void> {
    const results = await Promise.allSettled(
      [...this.subscribers].map((subscriber) =>
        subscriber.onPaymentSettled(event),
      ),
    );
    for (const result of results) {
      if (result.status === 'rejected') {
        logger.error('Payment event subscriber failed', {
          paymentReference: event.paymentReference,
          status: event.status,
          error:
            result.reason instanceof Error
              ? result.reason.message
              : String(result.reason),
        });
      }
    }
  }
}

/** Process-wide bus; notification.routes.ts subscribes the notifier to it. */
export const paymentEvents = new PaymentEventBus();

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
        // Hard case 5: provider/user lookup failure must not fail or
        // block the payment that already settled.
        logger.error('Payment notification dispatch failed', {
          paymentReference: event.paymentReference,
          status: event.status,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    },
  };
}

/**
 * The exact hook the payments module calls after settling. Returns true
 * when an event was published, false for non-terminal states. Never throws.
 */
export async function publishPaymentSettledFromPayment(
  payment: PaymentSnapshotLike,
  bus: PaymentEventBus = paymentEvents,
): Promise<boolean> {
  const event = toPaymentSettledEvent(payment);
  if (!event) {
    return false;
  }
  await bus.publishPaymentSettled(event);
  return true;
}
