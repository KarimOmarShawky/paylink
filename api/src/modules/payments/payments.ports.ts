import type { AuthenticatedUser } from '../../lib/auth/auth.middleware';
import { CreatePaymentDTOType } from './payments.dto';
import { Payment } from './payments.model';

// Nada's Fees module calculator is passed in from payments.routes.ts;
// the default in PaymentsService (fee 0.00) is only for tests that do
// not inject one.
export type FeeCalculator = (
  input: CreatePaymentDTOType,
  authUser?: AuthenticatedUser,
) => string | Promise<string>;

export type BillerOutcome = 'completed' | 'failed' | 'unknown';

// The Biller Integration module is not built yet. When it is, pass its
// executor here instead of the simulation; the payment flow does not change.
export type BillerExecutor = (payment: Payment) => Promise<BillerOutcome>;

// Re-querying an Unknown payment (after 1, 5 and 15 minutes) asks the
// biller for the final answer without paying again. The Biller
// Integration module provides the real implementation.
export type BillerStatusQuery = (payment: Payment) => Promise<BillerOutcome>;
