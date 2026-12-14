import { AuthenticatedUser } from '../../lib/auth/auth.middleware';
import { Database } from '../../lib/db';
import { AppError } from '../../lib/error/error';
import { BalanceBucket, LedgerEntryType } from '../ledger/ledger.model';
import { LedgerRepository } from '../ledger/ledger.repo';
import { PaymentStatus } from '../payments/payments.model';
import { PaymentContext } from '../payments/payments.state';
import { WalletRepository } from '../wallet/wallet.repo';
import { ListRefundsDTOType, ReviewRefundDTOType } from './refund.dto';
import { RefundRepository } from './refund.repo';
import { RefundRequest, RefundRequestStatus } from './refund.model';

export class RefundService {
  constructor(
    private readonly refundRepository: RefundRepository,
    private readonly walletRepository: WalletRepository,
    private readonly ledgerRepository: LedgerRepository,
    private readonly database: Database,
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
        // Brief is silent on refunding the service fee; full charged total
        // is kept from PR #33 pending a team decision (see PR body).
        const request = await this.refundRepository.create(client, {
          payment_id: payment.id,
          user_id: payment.user_id,
          amount: payment.total_amount,
          reason,
        });
        await this.refundRepository.insertAudit(client, {
          actor_id: authUser.id,
          action: 'refund.requested',
          entity: 'refund_request',
          entity_id: request.id,
          details: `payment=${payment.id} amount=${request.amount} reason=${reason ?? 'not provided'}`,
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
  // FR-25 audit. Biller reversal and customer notification are not wired:
  // adapters (PR #36) and notifications (PR #35) are not on main yet, and
  // the brief biller contracts define no reversal call; reconciliation
  // (FR-26) is where a refunded payment must be flagged.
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
        // FR-11: the move goes through the State pattern, whose only
        // exit from Completed is this support-approved refund (FR-27).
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
      await this.refundRepository.insertAudit(client, {
        actor_id: reviewer.id,
        action: decision.status === 'approved' ? 'refund.approved' : 'refund.rejected',
        entity: 'refund_request',
        entity_id: request.id,
        details: `payment=${payment.id} amount=${request.amount} reason=${decision.status === 'rejected' ? decision.rejectionReason : (request.reason ?? 'not provided')}`,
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
