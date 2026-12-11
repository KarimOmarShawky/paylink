import { z } from 'zod';
import { FeeModel } from './fee.model';

const MONEY_REGEX = /^(0|[1-9]\d{0,16})(\.\d{1,2})?$/;
const RATE_REGEX = /^(0|[1-9]\d{0,2})(\.\d{1,4})?$/;

function parseScaledDecimal(value: string, scale: number): bigint {
  const [intPart = '0', fracPart = ''] = value.split('.');
  return (
    BigInt(intPart) * 10n ** BigInt(scale) +
    BigInt(fracPart.padEnd(scale, '0'))
  );
}

const positiveMoneySchema = z.string().trim()
  .regex(MONEY_REGEX, 'Amount must be a valid decimal')
  .refine((value) => /[1-9]/.test(value), 'Amount must be greater than zero');

const nonNegativeMoneySchema = z.string().trim()
  .regex(MONEY_REGEX, 'Money value must be a valid non-negative decimal');

const percentageRateSchema = z.string().trim()
  .regex(RATE_REGEX, 'Percentage rate must be a valid decimal')
  .refine(
    (value) => parseScaledDecimal(value, 4) <= 100_0000n,
    'Percentage rate cannot exceed 100',
  );

const commissionRateSchema = z.string().trim()
  .regex(RATE_REGEX, 'Commission rate must be a valid decimal')
  .refine(
    (value) => parseScaledDecimal(value, 4) <= 1_0000n,
    'Commission rate must be between 0 and 1',
  );

export const FeeRuleParamsDTO = z.object({
  id: z.string().uuid('Invalid fee rule ID'),
});

export type FeeRuleParamsDTOType = z.infer<typeof FeeRuleParamsDTO>;

export const CalculateFeeDTO = z.object({
  serviceType: z.string().trim().min(1, 'Service type is required'),
  billerCode: z.string().trim().min(1, 'Biller code cannot be empty').optional(),
  amount: positiveMoneySchema,
  isAgentAssisted: z.boolean().optional().default(false),
  at: z.string().datetime({ offset: true }).optional(),
});

export type CalculateFeeDTOType = z.infer<typeof CalculateFeeDTO>;

export const UpdateFeeRuleDTO = z
  .object({
    feeModel: z.enum(FeeModel).optional(),
    fixedAmount: nonNegativeMoneySchema.nullable().optional(),
    percentageRate: percentageRateSchema.nullable().optional(),
    minFee: nonNegativeMoneySchema.nullable().optional(),
    tierThreshold: nonNegativeMoneySchema.nullable().optional(),
    lowerTierFee: nonNegativeMoneySchema.nullable().optional(),
    upperTierFee: nonNegativeMoneySchema.nullable().optional(),
    commissionRate: commissionRateSchema.optional(),
    isActive: z.boolean().optional(),
  })
  .refine(
    (data) => Object.values(data).some((value) => value !== undefined),
    'At least one field must be provided to update',
  );

export type UpdateFeeRuleDTOType = z.infer<typeof UpdateFeeRuleDTO>;

export const CreatePromotionDTO = z
  .object({
    billerCode: z.string().trim().min(1, 'Biller code is required'),
    serviceType: z
      .string()
      .trim()
      .min(1, 'Service type cannot be empty')
      .optional(),
    startAt: z.string().datetime({ offset: true }),
    endAt: z.string().datetime({ offset: true }),
  })
  .refine(
    (data) => new Date(data.endAt).getTime() >= new Date(data.startAt).getTime(),
    'Promotion end date must be on or after start date',
  );

export type CreatePromotionDTOType = z.infer<typeof CreatePromotionDTO>;

export type CalculateFeeResponseDTO = {
  serviceType: string;
  billerCode: string | null;
  billAmount: string;
  feeAmount: string;
  totalAmount: string;
  commissionAmount: string;
  promotionApplied: boolean;
  feeModel: FeeModel;
};

export type FeeRuleDTO = {
  id: string;
  serviceType: string;
  billerCode: string | null;
  feeModel: FeeModel;
  fixedAmount: string | null;
  percentageRate: string | null;
  minFee: string | null;
  tierThreshold: string | null;
  lowerTierFee: string | null;
  upperTierFee: string | null;
  commissionRate: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
};

export type FeePromotionDTO = {
  id: string;
  billerCode: string;
  serviceType: string | null;
  startAt: Date;
  endAt: Date;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
};
