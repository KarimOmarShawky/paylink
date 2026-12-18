export const DAILY_TOTALS_TIME_ZONE = 'Africa/Cairo';

export interface DailyTotals {
  date: string;
  timeZone: typeof DAILY_TOTALS_TIME_ZONE;
  payments: {
    count: number;
    amount: string;
  };
  feesEarned: string;
  commissionsPaid: string;
  failuresByBiller: Array<{
    billerCode: string;
    count: number;
  }>;
}
