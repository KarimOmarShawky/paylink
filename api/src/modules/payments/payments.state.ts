import { AppError } from '../../lib/error/error';
import { PaymentStatus } from './payments.model';

// State Pattern (FR-11), following the pattern class diagram:
// - PaymentContext is the Context and holds the current state.
// - PaymentStateBase is StateBase.
// - Each concrete state class overrides change(context, next).
// - PaymentContext.request(next) delegates to state.change(context, next).
export class InvalidPaymentTransitionError extends AppError {
  constructor(from: PaymentStatus, to: PaymentStatus) {
    super(`Payment cannot move from ${from} to ${to}`, 409);
    this.name = 'InvalidPaymentTransitionError';
    Object.setPrototypeOf(this, InvalidPaymentTransitionError.prototype);
  }
}

export abstract class PaymentStateBase {
  abstract readonly status: PaymentStatus;

  abstract change(context: PaymentContext, next: PaymentStatus): void;

  protected changeTo(
    context: PaymentContext,
    next: PaymentStatus,
    allowedTransitions: readonly PaymentStatus[],
  ): void {
    if (!allowedTransitions.includes(next)) {
      throw new InvalidPaymentTransitionError(this.status, next);
    }

    context.setState(paymentStateFor(next));
  }
}

export class PaymentContext {
  private state: PaymentStateBase;

  constructor(status: PaymentStatus) {
    this.state = paymentStateFor(status);
  }

  get status(): PaymentStatus {
    return this.state.status;
  }

  setState(state: PaymentStateBase): void {
    this.state = state;
  }

  request(next: PaymentStatus): void {
    this.state.change(this, next);
  }
}

export class InitiatedState extends PaymentStateBase {
  readonly status = PaymentStatus.Initiated;

  change(context: PaymentContext, next: PaymentStatus): void {
    this.changeTo(context, next, [
      PaymentStatus.FundsHeld,
      PaymentStatus.Rejected,
    ]);
  }
}

export class FundsHeldState extends PaymentStateBase {
  readonly status = PaymentStatus.FundsHeld;

  change(context: PaymentContext, next: PaymentStatus): void {
    this.changeTo(context, next, [
      PaymentStatus.SentToBiller,
      // Recovery only: a persisted funds_held payment whose process
      // died before the biller call becomes Unknown, never refunded
      // automatically.
      PaymentStatus.Unknown,
    ]);
  }
}

export class SentToBillerState extends PaymentStateBase {
  readonly status = PaymentStatus.SentToBiller;

  change(context: PaymentContext, next: PaymentStatus): void {
    this.changeTo(context, next, [
      PaymentStatus.Completed,
      PaymentStatus.Failed,
      PaymentStatus.Unknown,
    ]);
  }
}

export class UnknownState extends PaymentStateBase {
  readonly status = PaymentStatus.Unknown;

  change(context: PaymentContext, next: PaymentStatus): void {
    this.changeTo(context, next, [
      PaymentStatus.Completed,
      PaymentStatus.Failed,
    ]);
  }
}

export class FailedState extends PaymentStateBase {
  readonly status = PaymentStatus.Failed;

  change(context: PaymentContext, next: PaymentStatus): void {
    this.changeTo(context, next, [PaymentStatus.Refunded]);
  }
}

export class CompletedState extends PaymentStateBase {
  readonly status = PaymentStatus.Completed;

  change(context: PaymentContext, next: PaymentStatus): void {
    // FR-27 exception: an approved refund of a completed payment.
    // Brief 2.5 calls Completed final; support-approved refund is the
    // only way out, and it is recorded in payment_state_changes.
    this.changeTo(context, next, [PaymentStatus.Refunded]);
  }
}

export class RefundedState extends PaymentStateBase {
  readonly status = PaymentStatus.Refunded;

  change(context: PaymentContext, next: PaymentStatus): void {
    this.changeTo(context, next, []);
  }
}

export class RejectedState extends PaymentStateBase {
  readonly status = PaymentStatus.Rejected;

  change(context: PaymentContext, next: PaymentStatus): void {
    this.changeTo(context, next, []);
  }
}

const STATE_CLASSES: Record<PaymentStatus, new () => PaymentStateBase> = {
  [PaymentStatus.Initiated]: InitiatedState,
  [PaymentStatus.FundsHeld]: FundsHeldState,
  [PaymentStatus.SentToBiller]: SentToBillerState,
  [PaymentStatus.Completed]: CompletedState,
  [PaymentStatus.Failed]: FailedState,
  [PaymentStatus.Unknown]: UnknownState,
  [PaymentStatus.Refunded]: RefundedState,
  [PaymentStatus.Rejected]: RejectedState,
};

export function paymentStateFor(status: PaymentStatus): PaymentStateBase {
  return new STATE_CLASSES[status]();
}
