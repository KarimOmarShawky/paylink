import { AppError } from '../../lib/error/error';
import type { AuthenticatedUser } from '../../lib/auth/auth.middleware';
import { WalletRepository } from '../wallet/wallet.repo';
import {
  BalanceResponseDTO,
  HistoryEntryDTO,
  HistoryQueryDTOType,
} from './ledger.dto';
import { LedgerEntry } from './ledger.model';
import { LedgerRepository } from './ledger.repo';

export class LedgerService {
  constructor(
    private readonly walletRepository: WalletRepository,
    private readonly ledgerRepository: LedgerRepository,
  ) {}

  private async getWalletForReader(
    authUser: AuthenticatedUser,
    userId: string,
  ) {
    if (authUser.id !== userId && authUser.role !== 'admin') {
      throw new AppError('You cannot access this wallet', 403);
    }

    const wallet = await this.walletRepository.findByUserId(userId);

    if (!wallet) {
      throw new AppError('Wallet not found', 404);
    }

    return wallet;
  }

  private toHistoryEntryDTO(entry: LedgerEntry): HistoryEntryDTO {
    return {
      id: entry.id,
      walletId: entry.wallet_id,
      type: entry.type,
      bucket: entry.bucket,
      amount: entry.amount,
      reference: entry.reference,
      createdAt: entry.created_at,
    };
  }

  async getBalance(
    authUser: AuthenticatedUser,
    userId: string,
  ): Promise<BalanceResponseDTO> {
    const wallet = await this.getWalletForReader(authUser, userId);
    const balance = await this.ledgerRepository.getBalance(wallet.id);

    return {
      walletId: wallet.id,
      userId,
      balance,
    };
  }

  async getHistory(
    authUser: AuthenticatedUser,
    userId: string,
    query: HistoryQueryDTOType,
  ): Promise<HistoryEntryDTO[]> {
    const wallet = await this.getWalletForReader(authUser, userId);
    const entries = await this.ledgerRepository.listHistory(
      wallet.id,
      query.limit,
      query.offset,
    );

    return entries.map((entry) => this.toHistoryEntryDTO(entry));
  }
}
