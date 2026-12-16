import { PaymentStatus } from './payments.model';
import {
  CompletedState,
  InitiatedState,
  InvalidPaymentTransitionError,
  PaymentContext,
  paymentStateFor,
  SentToBillerState,
} from './payments.state';

describe('Payment State Pattern', () => {
  it('creates the state class matching the stored status', () => {
    expect(paymentStateFor(PaymentStatus.Initiated)).toBeInstanceOf(
      InitiatedState,
    );
    expect(paymentStateFor(PaymentStatus.SentToBiller)).toBeInstanceOf(
      SentToBillerState,
    );
    expect(paymentStateFor(PaymentStatus.Completed)).toBeInstanceOf(
      CompletedState,
    );
  });

  it('lets the context request a transition through the current state', () => {
    const context = new PaymentContext(PaymentStatus.Initiated);

    context.request(PaymentStatus.FundsHeld);
    expect(context.status).toBe(PaymentStatus.FundsHeld);

    context.request(PaymentStatus.SentToBiller);
    expect(context.status).toBe(PaymentStatus.SentToBiller);
  });

  it('rejects a transition the current state does not allow', () => {
    const context = new PaymentContext(PaymentStatus.Initiated);

    expect(() => context.request(PaymentStatus.Completed)).toThrow(
      InvalidPaymentTransitionError,
    );
    expect(context.status).toBe(PaymentStatus.Initiated);
  });

  it('keeps refunded and rejected fully final (brief 2.5)', () => {
    for (const status of [
      PaymentStatus.Refunded,
      PaymentStatus.Rejected,
    ]) {
      for (const next of Object.values(PaymentStatus)) {
        const context = new PaymentContext(status);
        expect(() => context.request(next)).toThrow(
          InvalidPaymentTransitionError,
        );
        expect(context.status).toBe(status);
      }
    }
  });

  // The sole documented exception to "Completed is final" (2.5) is the
  // FR-27 support-approved refund: Completed -> Refunded, nothing else.
  it('allows completed -> refunded as the sole exit from completed (FR-27)', () => {
    for (const next of Object.values(PaymentStatus)) {
      const context = new PaymentContext(PaymentStatus.Completed);
      if (next === PaymentStatus.Refunded) {
        context.request(next);
        expect(context.status).toBe(PaymentStatus.Refunded);
      } else {
        expect(() => context.request(next)).toThrow(
          InvalidPaymentTransitionError,
        );
        expect(context.status).toBe(PaymentStatus.Completed);
      }
    }
  });
});
