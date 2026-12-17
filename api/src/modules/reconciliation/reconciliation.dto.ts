import { z } from 'zod';

const money = z
  .string()
  .trim()
  .regex(/^(0|[1-9]\d{0,16})(\.\d{1,2})?$/, 'Amount must be a valid decimal');

function isRealCalendarDate(value: string): boolean {
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year!, month! - 1, day!));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month! - 1 &&
    date.getUTCDate() === day
  );
}

// One settlement file, already parsed by the caller (the biller's
// CSV/XML parsing belongs to Biller Integration). Amount is the
// bill amount, without PayLink's fee.
export const CreateReconciliationReportDTO = z
  .object({
    billerCode: z.string().trim().min(1).max(50).optional(),
    settlementDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'settlementDate must be YYYY-MM-DD')
      .refine(isRealCalendarDate, 'settlementDate must be a real date'),
    entries: z
      .array(
        z
          .object({
            reference: z.string().trim().min(1).max(200),
            amount: money,
            status: z.enum(['paid', 'failed']),
          })
          .strict(),
      )
      .max(10000),
  })
  .strict();

export type CreateReconciliationReportDTOType = z.infer<
  typeof CreateReconciliationReportDTO
>;

export const ReconciliationReportParamsDTO = z.object({
  id: z.string().uuid('Invalid report ID'),
});
