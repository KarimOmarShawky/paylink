import { logger } from '../../lib/logger/logger';
import { BillerAdapterFactory } from './biller-adapter.factory';
import {
  BillerIntegrationCode,
  BillerPaymentResult,
} from './integration.types';

/**
 * The payment fields the executor needs, declared structurally so this
 * module does not import Payment Processing. A `Payment` row from
 * payments.model.ts satisfies this shape as-is.
 */
export interface ExecutablePayment {
  reference: string;
  biller_code: string;
  service_code: string;
  bill_reference: string;
  /** Bill amount only, exact decimal string. The fee is never sent. */
  amount: string;
}

export type BillerOutcome = 'completed' | 'failed' | 'unknown';

/** Same shape as `BillerExecutor` in payments.ports.ts. */
export type BillerExecutor = (payment: ExecutablePayment) => Promise<BillerOutcome>;

/** Same shape as `BillerStatusQuery` in payments.ports.ts. */
export type BillerStatusQuery = (payment: ExecutablePayment) => Promise<BillerOutcome>;

const KNOWN_CODES: readonly BillerIntegrationCode[] = [
  'ELECTROCO',
  'AQUACO',
  'TOPUPNET',
];

export function toIntegrationCode(billerCode: string): BillerIntegrationCode | null {
  const normalized = billerCode.trim().toUpperCase();
  return (KNOWN_CODES as readonly string[]).includes(normalized)
    ? (normalized as BillerIntegrationCode)
    : null;
}

function toOutcome(result: BillerPaymentResult): BillerOutcome {
  // 'pending' is TopUpNet's "accepted, callback later" (FR-14) and
  // 'unknown' is any answer we cannot prove. Both keep the money held:
  // the payment becomes Unknown and only a callback / re-query /
  // reconciliation may settle it. Never refund on either.
  if (result.status === 'completed') return 'completed';
  if (result.status === 'failed') return 'failed';
  return 'unknown';
}

/**
 * Real biller executor for Payment Processing, replacing the simulation
 * in payments.simulated-biller.ts. It never throws: any adapter failure
 * (timeout, network, malformed answer, unknown biller code) is not proof
 * the biller refused, so the safe outcome is 'unknown' with funds held.
 */
export function createBillerExecutor(
  factory: BillerAdapterFactory,
): BillerExecutor {
  return async (payment) => {
    const code = toIntegrationCode(payment.biller_code);
    if (!code) {
      logger.error('No biller adapter for payment biller_code; outcome unknown', {
        reference: payment.reference,
        billerCode: payment.biller_code,
      });
      return 'unknown';
    }
    try {
      const result = await factory.getAdapter(code).pay({
        // The payment reference is the unique reference sent to the
        // biller (brief step 6); TopUpNet echoes it in the callback.
        transactionId: payment.reference,
        billerReference: payment.bill_reference,
        serviceType: payment.service_code,
        // The payment row stores no separate account/meter number, so
        // the bill reference from inquiry doubles as the account number.
        accountNumber: payment.bill_reference,
        billAmountEgp: payment.amount,
        currency: 'EGP',
      });
      logger.info('Biller payment answered', {
        reference: payment.reference,
        billerCode: code,
        status: result.status,
        providerReference: result.providerReference,
        errorCode: result.errorCode,
      });
      return toOutcome(result);
    } catch (error) {
      logger.error(error instanceof Error ? error : new Error(String(error)), {
        reference: payment.reference,
        billerCode: code,
        outcome: 'unknown',
      });
      return 'unknown';
    }
  };
}

/**
 * Real status re-query for Unknown payments (FR-13, 1/5/15 minutes).
 * Read-only at the biller: it asks, it never pays again. No definite
 * answer means the payment stays Unknown.
 */
export function createBillerStatusQuery(
  factory: BillerAdapterFactory,
): BillerStatusQuery {
  return async (payment) => {
    const code = toIntegrationCode(payment.biller_code);
    if (!code) return 'unknown';
    try {
      const result = await factory.getAdapter(code).queryStatus({
        transactionId: payment.reference,
        serviceType: payment.service_code,
        accountNumber: payment.bill_reference,
      });
      return toOutcome(result);
    } catch (error) {
      logger.error(error instanceof Error ? error : new Error(String(error)), {
        reference: payment.reference,
        billerCode: code,
        outcome: 'unknown',
      });
      return 'unknown';
    }
  };
}
