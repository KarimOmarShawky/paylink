import { z } from 'zod';
import { WalletBalance } from '../ledger/ledger.model';
import { PaymentStatus } from './payments.model';

export const CreatePaymentDTO = z.object({
  billerCode: z.string().trim().min(1).max(50),
  serviceCode: z.string().trim().min(1).max(50),
  billReference: z.string().trim().min(1).max(100),
  // Money stays a string so it never passes through floating-point math.
  // The 5..10,000 EGP limits (FR-18) are checked in the service, because
  // breaking them must create a Rejected payment, not a 422.
  amount: z
    .string()
    .trim()
    .regex(/^(0|[1-9]\d{0,16})(\.\d{1,2})?$/, 'Amount must be a valid decimal')
    .refine(
      (amount) => /[1-9]/.test(amount),
      'Amount must be greater than zero',
    ),
});

export type CreatePaymentDTOType = z.infer<typeof CreatePaymentDTO>;

export const PaymentParamsDTO = z.object({
  reference: z.string().trim().min(1).max(100),
});

export type PaymentParamsDTOType = z.infer<typeof PaymentParamsDTO>;

// Manual resolution of an Unknown/stuck payment (support/admin only).
export const ResolvePaymentDTO = z.object({
  outcome: z.enum(['completed', 'failed']),
});

export type ResolvePaymentDTOType = z.infer<typeof ResolvePaymentDTO>;

export type PaymentResponseDTO = {
  id: string;
  reference: string;
  userId: string;
  walletId: string;
  billerCode: string;
  serviceCode: string;
  billReference: string;
  amount: string;
  feeAmount: string;
  agentId: string | null;
  commissionAmount: string;
  totalAmount: string;
  status: PaymentStatus;
  failureReason: string | null;
  balance: WalletBalance;
  createdAt: Date;
  updatedAt: Date;
};

export type PaymentStateChangeDTO = {
  fromStatus: PaymentStatus | null;
  toStatus: PaymentStatus;
  reason: string | null;
  createdAt: Date;
};

export type PaymentDetailsDTO = PaymentResponseDTO & {
  history: PaymentStateChangeDTO[];
};
