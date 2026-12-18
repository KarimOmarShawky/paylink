import { AppError } from '../../lib/error/error';
import { DailyTotals, DAILY_TOTALS_TIME_ZONE } from './daily-totals.model';
import { DailyTotalsRepositoryPort } from './daily-totals.repo';

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function isRealCalendarDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) {
    return false;
  }

  const [year, month, day] = value.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

export function cairoDate(now: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: DAILY_TOTALS_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const value = Object.fromEntries(
    parts.map((part) => [part.type, part.value]),
  );
  return `${value.year}-${value.month}-${value.day}`;
}

export class DailyTotalsService {
  constructor(
    private readonly repository: DailyTotalsRepositoryPort,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async getDailyTotals(date?: string): Promise<DailyTotals> {
    const selectedDate = date ?? cairoDate(this.now());
    if (!isRealCalendarDate(selectedDate)) {
      throw new AppError(
        'date must be a real calendar date in YYYY-MM-DD format',
        422,
      );
    }
    return this.repository.getDailyTotals(selectedDate);
  }
}
