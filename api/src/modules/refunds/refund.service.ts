import { AuthenticatedUser } from '../../lib/auth/auth.middleware';
import { Database } from '../../lib/db';
import { AppError } from '../../lib/error/error';
import { BalanceBucket, LedgerEntryType } from '../ledger/ledger.model';
import { LedgerRepository } from '../ledger/ledger.repo';
import { PaymentStatus } from '../payments/payments.model';
import { PaymentContext } from '../payments/payments.state';
import { WalletRepository } from '../wallet/wallet.repo';
import { AuditAction } from '../audit/audit.model';
import type { AuditWriter } from '../audit/audit.service';
import { ListRefundsDTOType, ReviewRefundDTOType } from './refund.dto';
import { RefundRepository } from './refund.repo';
import { RefundRequest, RefundRequestStatus } from './refund.model';

export class RefundService {
  constructor(
    private readonly refundRepository: RefundRepository,
    private readonly walletRepository: WalletRepository,
    private readonly ledgerRepository: LedgerRepository,
    private readonly database: Database,
    // FR-25 audit writer, wired in refund.routes.ts. Optional so unit
    // tests can construct the service without it, like PaymentsService.
    private readonly audit?: AuditWriter,
  ) {}

  // FR-27: customer requests a refund of a completed payment.
  // Lock order wallet -> payment, same as payment settle (no deadlock).
  async createRequest(
    authUser: AuthenticatedUser,
    paymentId: string,
    reason: string | null = null,
  ): Promise<RefundRequest> {
    return this.database.transaction(async (client) => {
      const seen = await this.refundRepository.findPayment(paymentId, client);
      if (!seen) throw new AppError('Payment not found', 404);
      if (seen.user_id !== authUser.id) {
        throw new AppError('You cannot request a refund for this payment', 403);
      }
      const wallet = await this.walletRepository.findByUserIdForUpdate(seen.user_id, client);
      if (!wallet) throw new AppError('Wallet not found', 404);
      const payment = await this.refundRepository.findPaymentForUpdate(paymentId, client);
      if (!payment) throw new AppError('Payment not found', 404);
      if (payment.status !== 'completed') {
        throw new AppError('Only completed payments can be refunded', 409);
      }
      try {
        // Team decision (Karim, 2026-12-15): an FR-27 refund returns
        // the bill amount only; PayLink keeps the service fee, because
        // the refund is requested for a completed payment and the
        // service was already provided. Example: bill 100.00 + fee
        // 2.50 charged 102.50; approved refund credits 100.00 and the
        // 2.50 fee ledger entry stays. Failed/unknown payments are
        // different: their hold (fee included) is released in full.
        const request = await this.refundRepository.create(client, {
          payment_id: payment.id,
          user_id: payment.user_id,
          amount: payment.amount,
          reason,
        });
        await this.audit?.record(client, {
          actorId: authUser.id,
          actorRole: authUser.role,
          action: AuditAction.RefundRequested,
          entityType: 'refund_request',
          entityReference: request.id,
          amount: request.amount,
          reason: reason ?? 'not provided',
          metadata: { paymentId: payment.id },
        });
        return request;
      } catch (error) {
        if ((error as { code?: string }).code === '23505') {
          throw new AppError('A refund request already exists for this payment', 409);
        }
        throw error;
      }
    });
  }

  // FR-27: support approves it. No self-review. Approval credits the wallet,
  // moves the payment completed -> refunded with state history, and writes
  // FR-25 audit. Biller reversal is not wired: the brief biller contracts
  // define no reversal call, so reconciliation (FR-26) is where a refunded
  // payment must be flagged. No payment-settled notification is published
  // here either: the notification helper maps 'refunded' to the
  // biller-refused failure message, which would be wrong for an approved
  // refund.
  async reviewRequest(
    reviewer: AuthenticatedUser,
    refundId: string,
    decision: ReviewRefundDTOType,
  ): Promise<RefundRequest> {
    return this.database.transaction(async (client) => {
      const seen = await this.refundRepository.findById(refundId, client);
      if (!seen) throw new AppError('Refund request not found', 404);
      if (seen.user_id === reviewer.id) {
        throw new AppError('You cannot review your own refund request', 403);
      }
      const wallet = await this.walletRepository.findByUserIdForUpdate(seen.user_id, client);
      if (!wallet) throw new AppError('Wallet not found', 404);
      const payment = await this.refundRepository.findPaymentForUpdate(seen.payment_id, client);
      if (!payment) throw new AppError('Payment not found', 404);
      const request = await this.refundRepository.findByIdForUpdate(refundId, client);
      if (!request) throw new AppError('Refund request not found', 404);
      if (request.status !== RefundRequestStatus.Pending) {
        throw new AppError('Refund request has already been reviewed', 409);
      }
      if (decision.status === 'approved') {
        if (payment.status !== 'completed') {
          throw new AppError('Only completed payments can be refunded', 409);
        }
        if (wallet.id !== payment.wallet_id) {
          throw new AppError('Payment wallet does not match the customer wallet', 409);
        }
        // FR-11/FR-27: the move goes through the State pattern. This
        // support-approved refund is the sole documented exception to
        // brief 2.5's "Completed is final" — see CompletedState in
        // payments.state.ts for the full resolution. This method is
        // the gate that makes it an approved refund and not a general
        // exit: pending request only, support/admin route, no
        // self-review, state history + FR-25 audit in this transaction.
        new PaymentContext(payment.status as PaymentStatus).request(PaymentStatus.Refunded);
        await this.ledgerRepository.insertEntry(client, {
          wallet_id: wallet.id,
          type: LedgerEntryType.Refund,
          bucket: BalanceBucket.Available,
          amount: request.amount,
          reference: `refund:${request.id}`,
        });
        await this.refundRepository.markPaymentRefunded(
          client,
          payment.id,
          `Approved refund ${request.id}`,
        );
      }
      const updated = await this.refundRepository.updateReview(
        client,
        request.id,
        decision.status === 'approved' ? RefundRequestStatus.Approved : RefundRequestStatus.Rejected,
        reviewer.id,
        decision.status === 'rejected' ? decision.rejectionReason : null,
      );
      await this.audit?.record(client, {
        actorId: reviewer.id,
        actorRole: reviewer.role,
        action:
          decision.status === 'approved'
            ? AuditAction.RefundApproved
            : AuditAction.RefundRejected,
        entityType: 'refund_request',
        entityReference: request.id,
        amount: request.amount,
        reason:
          decision.status === 'rejected'
            ? decision.rejectionReason
            : (request.reason ?? 'not provided'),
        metadata: { paymentId: payment.id },
      });
      return updated;
    });
  }

  async listRequests(authUser: AuthenticatedUser, query: ListRefundsDTOType): Promise<RefundRequest[]> {
    const status = query.status as RefundRequestStatus | undefined;
    if (authUser.role === 'support' || authUser.role === 'admin') {
      return this.refundRepository.listForSupport(query.limit, query.offset, status);
    }
    return this.refundRepository.listForUser(authUser.id, query.limit, query.offset, status);
  }
}
