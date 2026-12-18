import { Pool } from 'pg';
import { DailyTotals, DAILY_TOTALS_TIME_ZONE } from './daily-totals.model';

export interface DailyTotalsRepositoryPort {
  getDailyTotals(date: string): Promise<DailyTotals>;
}

interface TotalsRow {
  payment_count: number;
  payment_amount: string;
  fees_earned: string;
  commissions_paid: string;
}

interface FailureRow {
  biller_code: string;
  failure_count: number;
}

type Queryable = Pick<Pool, 'query'>;

export class DailyTotalsRepository implements DailyTotalsRepositoryPort {
  constructor(private readonly db: Queryable) {}

  async getDailyTotals(date: string): Promise<DailyTotals> {
    // A PayLink business day is a calendar day in Africa/Cairo. The
    // half-open range below is [Cairo midnight, next Cairo midnight),
    // converted by PostgreSQL so DST changes cannot move the boundary.
    const range = `
      WITH day_range AS (
        SELECT
          ($1::date::timestamp AT TIME ZONE '${DAILY_TOTALS_TIME_ZONE}')
            AS starts_at,
          (($1::date + 1)::timestamp
            AT TIME ZONE '${DAILY_TOTALS_TIME_ZONE}') AS ends_at
      )
    `;

    const totals = await this.db.query<TotalsRow>(
      `
        ${range},
        completed_payments AS (
          SELECT DISTINCT ON (p.id)
            p.id,
            p.amount
          FROM payments p
          JOIN payment_state_changes psc
            ON psc.payment_id = p.id
           AND psc.to_status = 'completed'
          CROSS JOIN day_range
          WHERE psc.created_at >= day_range.starts_at
            AND psc.created_at < day_range.ends_at
          ORDER BY p.id, psc.sequence ASC
        )
        SELECT
          COUNT(cp.id)::int AS payment_count,
          COALESCE(SUM(cp.amount), 0)::numeric(19, 2)::text
            AS payment_amount,
          COALESCE((
            SELECT SUM(-le.amount)
            FROM ledger_entries le
            CROSS JOIN day_range
            WHERE le.type = 'fee'
              AND le.created_at >= day_range.starts_at
              AND le.created_at < day_range.ends_at
          ), 0)::numeric(19, 2)::text AS fees_earned,
          COALESCE((
            SELECT SUM(le.amount)
            FROM ledger_entries le
            CROSS JOIN day_range
            WHERE le.type = 'commission'
              AND le.created_at >= day_range.starts_at
              AND le.created_at < day_range.ends_at
          ), 0)::numeric(19, 2)::text AS commissions_paid
        FROM completed_payments cp
      `,
      [date],
    );

    const failures = await this.db.query<FailureRow>(
      `
        ${range},
        failed_payments AS (
          SELECT DISTINCT ON (p.id)
            p.id,
            p.biller_code
          FROM payments p
          JOIN payment_state_changes psc
            ON psc.payment_id = p.id
           AND psc.to_status = 'failed'
          CROSS JOIN day_range
          WHERE psc.created_at >= day_range.starts_at
            AND psc.created_at < day_range.ends_at
          ORDER BY p.id, psc.sequence ASC
        )
        SELECT
          biller_code,
          COUNT(*)::int AS failure_count
        FROM failed_payments
        GROUP BY biller_code
        ORDER BY biller_code ASC
      `,
      [date],
    );

    const row = totals.rows[0] ?? {
      payment_count: 0,
      payment_amount: '0.00',
      fees_earned: '0.00',
      commissions_paid: '0.00',
    };

    return {
      date,
      timeZone: DAILY_TOTALS_TIME_ZONE,
      payments: {
        count: Number(row.payment_count),
        amount: row.payment_amount,
      },
      feesEarned: row.fees_earned,
      commissionsPaid: row.commissions_paid,
      failuresByBiller: failures.rows.map((failure) => ({
        billerCode: failure.biller_code,
        count: Number(failure.failure_count),
      })),
    };
  }
}
