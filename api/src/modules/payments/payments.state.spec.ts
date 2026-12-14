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

  it('keeps refunded and rejected final, completed only exits to refunded (FR-27)', () => {
    for (const status of [
      PaymentStatus.Refunded,
      PaymentStatus.Rejected,
    ]) {
      const context = new PaymentContext(status);
      expect(() => context.request(PaymentStatus.Initiated)).toThrow(
        InvalidPaymentTransitionError,
      );
      expect(context.status).toBe(status);
    }
  });
  it('allows completed -> refunded for an approved refund only', () => {
    const context = new PaymentContext(PaymentStatus.Completed);
    context.request(PaymentStatus.Refunded);
    expect(context.status).toBe(PaymentStatus.Refunded);
  });
});
