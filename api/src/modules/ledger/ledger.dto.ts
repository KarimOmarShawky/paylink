import { z } from 'zod';
import {
  BalanceBucket,
  LedgerEntryType,
  WalletBalance,
} from './ledger.model';

export const HistoryQueryDTO = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});

export type HistoryQueryDTOType = z.infer<typeof HistoryQueryDTO>;

export type BalanceResponseDTO = {
  walletId: string;
  userId: string;
  balance: WalletBalance;
};

export type HistoryEntryDTO = {
  id: string;
  walletId: string;
  type: LedgerEntryType;
  bucket: BalanceBucket;
  amount: string;
  reference: string | null;
  createdAt: Date;
};
