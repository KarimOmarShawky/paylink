import { z } from 'zod';
import { WalletBalance } from '../ledger/ledger.model';
import { TopUpMethod } from './wallet.model';

export const WalletParamsDTO = z.object({
  userId: z.string().uuid('Invalid user ID'),
});

export type WalletParamsDTOType = z.infer<typeof WalletParamsDTO>;

// Money stays a string so it never passes through floating-point math.
export const TopUpDTO = z.object({
  amount: z
    .string()
    .trim()
    .regex(/^(0|[1-9]\d{0,16})(\.\d{1,2})?$/, 'Amount must be a valid decimal')
    .refine((amount) => /[1-9]/.test(amount), 'Amount must be greater than zero'),
  method: z.enum(TopUpMethod),
});

export type TopUpDTOType = z.infer<typeof TopUpDTO>;

export type TopUpResponseDTO = {
  walletId: string;
  userId: string;
  amount: string;
  method: TopUpMethod;
  balance: WalletBalance;
};
