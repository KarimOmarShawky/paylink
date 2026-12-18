import type { AuthenticatedUser } from '../../lib/auth/auth.middleware';
import type { DbExecutor } from '../../lib/db';
import { CreatePaymentDTOType } from './payments.dto';
import { Payment } from './payments.model';

// The Fees module returns the fee and, for an agent-assisted payment,
// the agent commission (brief section 2.6: 40% of the fee, credited to
// the agent's wallet when the payment completes, FR-17). A plain string
// is still accepted as fee-only with no commission, for tests.
export interface FeeCalculation {
  feeAmount: string;
  commissionAmount: string;
}

// Nada's Fees module calculator is passed in from payments.routes.ts;
// the default in PaymentsService (fee 0.00) is only for tests that do
// not inject one.
export type FeeCalculator = (
  input: CreatePaymentDTOType,
  authUser?: AuthenticatedUser,
) => string | FeeCalculation | Promise<string | FeeCalculation>;

export type BillerOutcome = 'completed' | 'failed' | 'unknown';

// The Biller Integration module is not built yet. When it is, pass its
// executor here instead of the simulation; the payment flow does not change.
export type BillerExecutor = (payment: Payment) => Promise<BillerOutcome>;

// Re-querying an Unknown payment (after 1, 5 and 15 minutes) asks the
// biller for the final answer without paying again. The Biller
// Integration module provides the real implementation.
export type BillerStatusQuery = (payment: Payment) => Promise<BillerOutcome>;

// FR-24 configurable transaction limits (min, max, basic/verified daily
// limits). Wired in payments.routes.ts from LimitsService so admin edits
// apply to new payments immediately without redeploying.
export interface PaymentLimits {
  minAmount: string;
  maxAmount: string;
  basicDailyLimit: string;
  verifiedDailyLimit: string;
}

export type LimitsReader = (
  executor?: DbExecutor,
) => PaymentLimits | Promise<PaymentLimits>;
