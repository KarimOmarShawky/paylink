import { z } from 'zod';

const money = z
  .string()
  .trim()
  .regex(/^(0|[1-9]\d{0,16})(\.\d{1,2})?$/, 'Amount must be a valid decimal');

export function cairoToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

function isNotFutureCairoDate(value: string): boolean {
  return value <= cairoToday();
}

function isRealCalendarDate(value: string): boolean {
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year!, month! - 1, day!));
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month! - 1 &&
    date.getUTCDate() === day
  );
}

// One biller's daily settlement file, already parsed by the caller
// (the biller's CSV/XML parsing belongs to Biller Integration).
// billerCode is required: a settlement file is one biller's list, and
// missing/Unknown scope is defined by that biller plus
// settlementDate. Amount is the bill amount, without fee.
//
// fileComplete is the uploader's explicit attestation that this is
// the biller's complete file for settlementDate. It defaults to
// false. Absence from the file only resolves an Unknown payment as
// failed when fileComplete is true, the file is non-empty, and
// settlementDate is before today in Africa/Cairo (the day has
// ended): absence from today's still-growing file, an empty file or
// an unattested file is never proof the biller did not receive the
// money (brief 2.5). Explicit paid/failed entries resolve Unknown
// payments on any date.
export const CreateReconciliationReportDTO = z
  .object({
    billerCode: z.string().trim().min(1, 'billerCode is required').max(50),
    settlementDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/, 'settlementDate must be YYYY-MM-DD')
      .refine(isRealCalendarDate, 'settlementDate must be a real date')
      .refine(
        isNotFutureCairoDate,
        'settlementDate cannot be in the future',
      ),
    fileComplete: z.boolean().default(false),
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
