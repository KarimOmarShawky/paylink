import { z } from 'zod';

const MONEY_REGEX = /^(0|[1-9]\d{0,16})(\.\d{1,2})?$/;

const positiveMoneySchema = z
  .string()
  .trim()
  .regex(MONEY_REGEX, 'Limit amount must be a valid decimal')
  .refine(
    (value) => /[1-9]/.test(value),
    'Limit amount must be greater than zero',
  );

export const UpdateLimitsDTO = z
  .object({
    minAmount: positiveMoneySchema.optional(),
    maxAmount: positiveMoneySchema.optional(),
    basicDailyLimit: positiveMoneySchema.optional(),
    verifiedDailyLimit: positiveMoneySchema.optional(),
  })
  .refine(
    (data) => Object.values(data).some((value) => value !== undefined),
    'At least one field must be provided to update',
  );

export type UpdateLimitsDTOType = z.infer<typeof UpdateLimitsDTO>;
