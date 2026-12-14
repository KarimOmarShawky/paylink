import { z } from 'zod';

export const CreateRefundDTO = z.object({
  paymentId: z.string().uuid('Invalid payment ID'),
});
export type CreateRefundDTOType = z.infer<typeof CreateRefundDTO>;

export const RefundParamsDTO = z.object({
  id: z.string().uuid('Invalid refund request ID'),
});

export const ReviewRefundDTO = z.discriminatedUnion('status', [
  z.object({ status: z.literal('approved') }),
  z.object({
    status: z.literal('rejected'),
    rejectionReason: z.string().trim().min(1, 'Rejection reason is required').max(1000),
  }),
]);
export type ReviewRefundDTOType = z.infer<typeof ReviewRefundDTO>;

export type RefundRequestDTO = {
  id: string;
  paymentId: string;
  userId: string;
  amount: string;
  status: string;
  rejectionReason: string | null;
  reviewedBy: string | null;
  createdAt: Date;
  reviewedAt: Date | null;
};
