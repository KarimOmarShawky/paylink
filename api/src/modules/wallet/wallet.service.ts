import type { AuthenticatedUser } from '../../lib/auth/auth.middleware';
import type { Database } from '../../lib/db';
import { AppError } from '../../lib/error/error';
import { logger } from '../../lib/logger/logger';
import {
  BalanceBucket,
  LedgerEntryType,
} from '../ledger/ledger.model';
import { LedgerRepository } from '../ledger/ledger.repo';
import { TopUpDTOType, TopUpResponseDTO } from './wallet.dto';
import { WalletRepository } from './wallet.repo';

export class WalletService {
  constructor(
    private readonly walletRepository: WalletRepository,
    private readonly ledgerRepository: LedgerRepository,
    private readonly database: Pick<Database, 'transaction'>,
  ) {}

  async topUp(
    authUser: AuthenticatedUser,
    userId: string,
    data: TopUpDTOType,
  ): Promise<TopUpResponseDTO> {
    if (authUser.id !== userId) {
      throw new AppError('You can only top up your own wallet', 403);
    }

    const result = await this.database.transaction(async (client) => {
      const wallet = await this.walletRepository.findByUserIdForUpdate(
        userId,
        client,
      );

      if (!wallet) {
        throw new AppError('Wallet not found', 404);
      }

      await this.ledgerRepository.insertEntry(client, {
        wallet_id: wallet.id,
        type: LedgerEntryType.TopUp,
        bucket: BalanceBucket.Available,
        amount: data.amount,
        reference: `topup:${data.method}`,
      });

      const balance = await this.ledgerRepository.getBalance(
        wallet.id,
        client,
      );

      return {
        walletId: wallet.id,
        userId,
        amount: data.amount,
        method: data.method,
        balance,
      };
    });

    logger.info('Wallet topped up', {
      userId,
      walletId: result.walletId,
      amount: result.amount,
      method: result.method,
    });

    return result;
  }
}
