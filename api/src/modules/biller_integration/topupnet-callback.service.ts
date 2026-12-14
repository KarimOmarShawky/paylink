import { timingSafeEqual } from 'node:crypto';
import { AppError } from '../../lib/error/error';
import { logger } from '../../lib/logger/logger';
import { TopUpNetCallback } from './integration.types';
import { BillerCallbackRepository } from './topupnet-callback.repository';

/**
 * Settles a payment from a definite biller answer. Implemented by
 * Payment Processing (PaymentsService.resolveUnknown): it is already
 * idempotent on final states, so even a callback that slips past the
 * dedupe table with a fresh callback_id cannot move money twice.
 * Returns the payment status after settling.
 */
export type PaymentSettler = (
  paymentReference: string,
  outcome: 'completed' | 'failed',
) => Promise<{ status: string }>;

export interface CallbackResult {
  received: true;
  /** true when this delivery changed nothing (duplicate / already final). */
  ignored: boolean;
  duplicate?: boolean;
  paymentReference: string;
  paymentStatus?: string;
}

function secretMatches(expected: string, provided: string | undefined): boolean {
  if (!provided) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(provided);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * FR-14 + hard case 6: accept TopUpNet's asynchronous callback, settle
 * the payment exactly once, ignore and log every duplicate.
 */
export class TopUpNetCallbackService {
  constructor(
    private readonly callbacks: BillerCallbackRepository,
    private readonly settlePayment: PaymentSettler,
    private readonly callbackSecret?: string,
  ) {}

  async handle(
    callback: TopUpNetCallback,
    providedSecret: string | undefined,
    rawPayload: unknown,
  ): Promise<CallbackResult> {
    if (this.callbackSecret) {
      if (!secretMatches(this.callbackSecret, providedSecret)) {
        logger.error('TopUpNet callback rejected: bad or missing secret', {
          callbackId: callback.callbackId,
          transactionId: callback.transactionId,
        });
        throw new AppError('Invalid callback secret', 401);
      }
    } else {
      // Local development only: docker-compose sets the secret.
      logger.info('TopUpNet callback accepted without a configured secret', {
        callbackId: callback.callbackId,
      });
    }

    const claim = await this.callbacks.claim(
      'TOPUPNET',
      callback.callbackId,
      callback.transactionId,
      callback.status,
      rawPayload,
    );

    if (claim.kind === 'duplicate-processed') {
      // Hard case 6: same callback again. First outcome wins, even if
      // this copy disagrees; log the disagreement for support.
      logger.info('Duplicate TopUpNet callback ignored', {
        callbackId: callback.callbackId,
        transactionId: callback.transactionId,
        firstOutcome: claim.outcome,
        duplicateOutcome: callback.status,
        conflicting: claim.outcome !== callback.status,
      });
      return {
        received: true,
        ignored: true,
        duplicate: true,
        paymentReference: claim.transactionId,
      };
    }

    if (claim.kind === 'duplicate-processing') {
      // Another delivery is settling right now. 409 tells the provider
      // to retry; by then the row is processed (ignored) or failed
      // (claimable). Answering 200 here could lose the callback if the
      // in-flight attempt then fails.
      throw new AppError('Callback is already being processed; retry later', 409);
    }

    try {
      const settled = await this.settlePayment(
        callback.transactionId,
        callback.status === 'success' ? 'completed' : 'failed',
      );
      await this.callbacks.markProcessed('TOPUPNET', callback.callbackId);
      const expected = callback.status === 'success' ? 'completed' : 'refunded';
      const ignored = settled.status !== expected;
      if (ignored) {
        // E.g. a fresh callback_id arriving after the payment already
        // reached a final state the other way. Money did not move.
        logger.info('TopUpNet callback for already-final payment ignored', {
          callbackId: callback.callbackId,
          transactionId: callback.transactionId,
          outcome: callback.status,
          paymentStatus: settled.status,
        });
      } else {
        logger.info('TopUpNet callback settled payment', {
          callbackId: callback.callbackId,
          transactionId: callback.transactionId,
          outcome: callback.status,
          paymentStatus: settled.status,
        });
      }
      return {
        received: true,
        ignored,
        paymentReference: callback.transactionId,
        paymentStatus: settled.status,
      };
    } catch (error) {
      // Release the claim so the provider's retry can settle. A 404
      // (unknown payment reference) is rethrown as-is: retrying the
      // same wrong reference will keep failing loudly, never silently
      // charge or refund anything.
      await this.callbacks.markFailed('TOPUPNET', callback.callbackId).catch(() => undefined);
      throw error;
    }
  }
}
