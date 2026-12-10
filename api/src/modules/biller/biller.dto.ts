import { z } from 'zod';
import { BillerProtocol, BillerStatus } from './biller.model';

// Amounts are decimal strings with at most two fractional digits.
// Convert to integer piastres for exact comparisons (never JS floating point).
function amountToPiastres(value: string): bigint {
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
}

// Create a new biller.
export const CreateBillerDTO = z.object({
  code: z.string().trim().min(1, 'Biller code is required'),
  name: z.string().trim().min(1, 'Biller name is required'),
  protocol: z.nativeEnum(BillerProtocol),
  timeout_seconds: z.number().int().positive().default(10),
});

export type CreateBillerDTOType =
  z.infer<typeof CreateBillerDTO>;

// Update an existing biller.
export const UpdateBillerDTO = z.object({
  name: z.string().trim().min(1).optional(),
  protocol: z.nativeEnum(BillerProtocol).optional(),
  status: z.nativeEnum(BillerStatus).optional(),
  timeout_seconds: z.number().int().positive().optional(),
});

export type UpdateBillerDTOType =
  z.infer<typeof UpdateBillerDTO>;

// Create a service under a biller.
export const CreateServiceDTO = z.object({
  biller_id: z.string().uuid(),
  service_type: z.string().trim().min(1),
  name: z.string().trim().min(1),
  min_amount: z.string().regex(
    /^\d+(\.\d{1,2})?$/,
    'Minimum amount must be a valid amount with up to 2 decimals',
  ),
  max_amount: z.string().regex(
    /^\d+(\.\d{1,2})?$/,
    'Maximum amount must be a valid amount with up to 2 decimals',
  ),
}).refine(
  (data) => amountToPiastres(data.max_amount) >= amountToPiastres(data.min_amount),
  {
    message: 'Maximum amount must be greater than or equal to minimum amount',
    path: ['max_amount'],
  },
);

export type CreateServiceDTOType =
  z.infer<typeof CreateServiceDTO>;

// Update an existing service.
export const UpdateServiceDTO = z.object({
  name: z.string().trim().min(1).optional(),
  min_amount: z.string().regex(/^\d+(\.\d{1,2})?$/).optional(),
  max_amount: z.string().regex(/^\d+(\.\d{1,2})?$/).optional(),
  is_active: z.boolean().optional(),
}).refine(
  (data) => Object.keys(data).length > 0,
  { message: 'At least one field must be provided' },
);

export type UpdateServiceDTOType =
  z.infer<typeof UpdateServiceDTO>;

// Create an input field for a service.
export const CreateInputFieldDTO = z.object({
  service_id: z.string().uuid(),
  field_name: z.string().trim().min(1),
  label: z.string().trim().min(1),
  validation_regex: z.string().nullable().optional(),
  is_required: z.boolean().default(true),
});

export type CreateInputFieldDTOType =
  z.infer<typeof CreateInputFieldDTO>;

// Update an existing input field.
export const UpdateInputFieldDTO = z.object({
  field_name: z.string().trim().min(1).optional(),
  label: z.string().trim().min(1).optional(),
  validation_regex: z.string().nullable().optional(),
  is_required: z.boolean().optional(),
}).refine(
  (data) => Object.keys(data).length > 0,
  { message: 'At least one field must be provided' },
);

export type UpdateInputFieldDTOType =
  z.infer<typeof UpdateInputFieldDTO>;