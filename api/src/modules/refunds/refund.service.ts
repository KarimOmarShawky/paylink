import { AuthenticatedUser } from '../../lib/auth/auth.middleware';
import { Database } from '../../lib/db';
import { AppError } from '../../lib/error/error';
import { BalanceBucket, LedgerEntryType } from '../ledger/ledger.model';
import { LedgerRepository } from '../ledger/ledger.repo';
import { WalletRepository } from '../wallet/wallet.repo';
import { ReviewRefundDTOType } from './refund.dto';
import { RefundRepository } from './refund.repo';
import { RefundRequest, RefundRequestStatus } from './refund.model';

export class RefundService {
  constructor(
    private readonly refundRepository: RefundRepository,
    private readonly walletRepository: WalletRepository,
    private readonly ledgerRepository: LedgerRepository,
    private readonly database: Database,
  ) {}

  async createRequest(authUser: AuthenticatedUser, paymentId: string): Promise<RefundRequest> {
    return this.database.transaction(async (client) => {
      const payment = await this.refundRepository.findPaymentForUpdate(paymentId, client);
      if (!payment) throw new AppError('Payment not found', 404);
      if (payment.user_id !== authUser.id) {
        throw new AppError('You cannot request a refund for this payment', 403);
      }
      if (payment.status !== 'completed') {
        throw new AppError('Only completed payments can be refunded', 409);
      }

      try {
        // Refund the full amount actually charged from the wallet (amount + fee).
        return await this.refundRepository.create(client, {
          payment_id: payment.id,
          user_id: payment.user_id,
          amount: payment.total_amount,
        });
      } catch (error) {
        if ((error as { code?: string }).code === '23505') {
          throw new AppError('A refund request already exists for this payment', 409);
        }
        throw error;
      }
    });
  }

  async reviewRequest(
    reviewer: AuthenticatedUser,
    refundId: string,
    decision: ReviewRefundDTOType,
  ): Promise<RefundRequest> {
    return this.database.transaction(async (client) => {
      const request = await this.refundRepository.findByIdForUpdate(refundId, client);
      if (!request) throw new AppError('Refund request not found', 404);
      if (request.status !== RefundRequestStatus.Pending) {
        throw new AppError('Refund request has already been reviewed', 409);
      }

      if (decision.status === 'Approved') {
        const wallet = await this.walletRepository.findByUserIdForUpdate(request.user_id, client);
        if (!wallet) throw new AppError('Wallet not found', 404);
        await this.ledgerRepository.insertEntry(client, {
          wallet_id: wallet.id,
          type: LedgerEntryType.Refund,
          bucket: BalanceBucket.Available,
          amount: request.amount,
          reference: `refund:${request.id}`,
        });
      }

      return this.refundRepository.updateReview(
        client,
        request.id,
        decision.status === 'Approved' ? RefundRequestStatus.Approved : RefundRequestStatus.Rejected,
        reviewer.id,
        decision.status === 'Rejected' ? decision.rejectionReason : null,
      );
    });
  }

  async listRequests(authUser: AuthenticatedUser): Promise<RefundRequest[]> {
    if (authUser.role === 'support' || authUser.role === 'admin') {
      return this.refundRepository.listPending();
    }
    return this.refundRepository.listForUser(authUser.id);
  }
}
