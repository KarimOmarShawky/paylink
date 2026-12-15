
import { z } from 'zod';
import { BillerProtocol, BillerStatus } from './biller.model';

// NUMERIC(12,2) allows 10 integer digits and 2 decimal digits.
const MAX_AMOUNT_PIASTRES = 999999999999n;
const AMOUNT_REGEX = /^\d+(\.\d{1,2})?$/;

function amountToPiastres(value: string): bigint {
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'));
}

const amountSchema = z.string()
  .regex(
    AMOUNT_REGEX,
    'Amount must be a valid decimal with up to 2 decimal places',
  )
  .refine(
    (value) => {
      // Avoid converting invalid strings to BigInt.
      if (!AMOUNT_REGEX.test(value)) return true;
      return amountToPiastres(value) <= MAX_AMOUNT_PIASTRES;
    },
    'Amount must not exceed 9999999999.99',
  );

// Create a new biller.
export const CreateBillerDTO = z.object({
  code: z.string().trim().min(1, 'Biller code is required'),
  name: z.string().trim().min(1, 'Biller name is required'),
  protocol: z.nativeEnum(BillerProtocol),
  timeout_seconds: z.number().int().positive().default(10),
});

export type CreateBillerDTOType = z.infer<typeof CreateBillerDTO>;

// Update an existing biller.
export const UpdateBillerDTO = z.object({
  name: z.string().trim().min(1).optional(),
  protocol: z.nativeEnum(BillerProtocol).optional(),
  status: z.nativeEnum(BillerStatus).optional(),
  timeout_seconds: z.number().int().positive().optional(),
});

export type UpdateBillerDTOType = z.infer<typeof UpdateBillerDTO>;

// Create a service under a biller.
export const CreateServiceDTO = z.object({
  biller_id: z.string().uuid(),
  service_type: z.string().trim().min(1),
  name: z.string().trim().min(1),
  min_amount: amountSchema,
  max_amount: amountSchema,
}).refine(
  (data) => {
    if (
      !AMOUNT_REGEX.test(data.min_amount) ||
      !AMOUNT_REGEX.test(data.max_amount)
    ) return true;

    return amountToPiastres(data.max_amount) >=
      amountToPiastres(data.min_amount);
  },
  {
    message: 'Maximum amount must be greater than or equal to minimum amount',
    path: ['max_amount'],
  },
);

export type CreateServiceDTOType = z.infer<typeof CreateServiceDTO>;

// Update an existing service.
export const UpdateServiceDTO = z.object({
  name: z.string().trim().min(1).optional(),
  min_amount: amountSchema.optional(),
  max_amount: amountSchema.optional(),
  is_active: z.boolean().optional(),
}).refine(
  (data) => Object.keys(data).length > 0,
  { message: 'At least one field must be provided' },
);

export type UpdateServiceDTOType = z.infer<typeof UpdateServiceDTO>;
const validationRegexSchema = z.string()
  .refine((value) => {
    try {
      new RegExp(value);
      return true;
    } catch {
      return false;
    }
  }, 'Invalid validation regex')
  .nullable()
  .optional();

// Create an input field for a service.
export const CreateInputFieldDTO = z.object({
  service_id: z.string().uuid(),
  field_name: z.string().trim().min(1),
  label: z.string().trim().min(1),
  validation_regex: validationRegexSchema,
  is_required: z.boolean().default(true),
});

export type CreateInputFieldDTOType = z.infer<typeof CreateInputFieldDTO>;

// Update an existing input field.
export const UpdateInputFieldDTO = z.object({
  field_name: z.string().trim().min(1).optional(),
  label: z.string().trim().min(1).optional(),
  validation_regex: validationRegexSchema,
  is_required: z.boolean().optional(),
}).refine(
  (data) => Object.keys(data).length > 0,
  { message: 'At least one field must be provided' },
);

export type UpdateInputFieldDTOType = z.infer<typeof UpdateInputFieldDTO>;

// Bill inquiry (FR-8): ask the biller what is owed before paying.
// accountReference is the meter / account / phone number; inputs may
// carry the catalog input fields by name when a service needs more
// than one. amount is only for mobile top-up, where the customer
// chooses how much to top up.
export const BillInquiryDTO = z.object({
  billerCode: z.string().trim().min(1).max(50),
  serviceType: z.string().trim().min(1).max(50),
  accountReference: z.string().trim().min(1).max(100),
  amount: z.string().trim()
    .regex(/^(0|[1-9]\d*)(\.\d{1,2})?$/, 'Amount must be a valid decimal')
    .optional(),
  inputs: z.record(z.string(), z.string().trim().max(200)).optional(),
});

export type BillInquiryDTOType = z.infer<typeof BillInquiryDTO>;

// TopUpNet asynchronous callback (FR-14). Snake_case is the wire format
// the mock/provider sends; camelCase is accepted too. transaction_id is
// the PayLink payment reference sent when the payment was created.
const callbackStatus = z.enum(['success', 'failed', 'completed', 'rejected'])
  .transform((value): 'success' | 'failed' =>
    value === 'success' || value === 'completed' ? 'success' : 'failed');

export const TopUpNetCallbackDTO = z.object({
  callback_id: z.string().trim().min(1).max(200).optional(),
  callbackId: z.string().trim().min(1).max(200).optional(),
  transaction_id: z.string().trim().min(1).max(200).optional(),
  transactionId: z.string().trim().min(1).max(200).optional(),
  payment_reference: z.string().trim().min(1).max(200).optional(),
  reference: z.string().trim().min(1).max(200).optional(),
  provider_reference: z.string().trim().max(200).optional(),
  status: callbackStatus,
  error_code: z.string().trim().max(100).optional(),
  message: z.string().trim().max(500).optional(),
}).superRefine((data, ctx) => {
  if (!data.callback_id && !data.callbackId) {
    ctx.addIssue({ code: 'custom', path: ['callback_id'], message: 'callback_id is required' });
  }
  if (!data.transaction_id && !data.transactionId && !data.payment_reference && !data.reference) {
    ctx.addIssue({ code: 'custom', path: ['transaction_id'], message: 'transaction_id is required' });
  }
}).transform((data) => ({
  callbackId: (data.callback_id ?? data.callbackId) as string,
  transactionId: (data.transaction_id ?? data.transactionId
    ?? data.payment_reference ?? data.reference) as string,
  providerReference: data.provider_reference ?? data.reference,
  status: data.status,
  errorCode: data.error_code,
  message: data.message,
}));

export type TopUpNetCallbackDTOType = z.infer<typeof TopUpNetCallbackDTO>;
