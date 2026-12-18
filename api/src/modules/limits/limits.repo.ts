import { Pool, PoolClient } from 'pg';
import { DbExecutor } from '../../lib/db';
import { TransactionLimitsRow } from './limits.model';

const LIMITS_COLUMNS = `
  id,
  min_amount::text AS min_amount,
  max_amount::text AS max_amount,
  basic_daily_limit::text AS basic_daily_limit,
  verified_daily_limit::text AS verified_daily_limit,
  updated_at
`;

export interface UpsertLimitsRecord {
  min_amount: string;
  max_amount: string;
  basic_daily_limit: string;
  verified_daily_limit: string;
}

export class LimitsRepository {
  constructor(private readonly db: Pool) {}

  async findGlobal(
    executor: DbExecutor = this.db,
  ): Promise<TransactionLimitsRow | null> {
    const result = await executor.query<TransactionLimitsRow>(
      `
        SELECT ${LIMITS_COLUMNS}
        FROM transaction_limits
        WHERE id = 'global'
        LIMIT 1
      `,
    );

    return result.rows[0] ?? null;
  }

  async findGlobalForUpdate(
    client: PoolClient,
  ): Promise<TransactionLimitsRow | null> {
    const result = await client.query<TransactionLimitsRow>(
      `
        SELECT ${LIMITS_COLUMNS}
        FROM transaction_limits
        WHERE id = 'global'
        LIMIT 1
        FOR UPDATE
      `,
    );

    return result.rows[0] ?? null;
  }

  async upsertGlobal(
    data: UpsertLimitsRecord,
    executor: DbExecutor = this.db,
  ): Promise<TransactionLimitsRow> {
    const result = await executor.query<TransactionLimitsRow>(
      `
        INSERT INTO transaction_limits (
          id,
          min_amount,
          max_amount,
          basic_daily_limit,
          verified_daily_limit
        )
        VALUES ('global', $1, $2, $3, $4)
        ON CONFLICT (id) DO UPDATE SET
          min_amount = EXCLUDED.min_amount,
          max_amount = EXCLUDED.max_amount,
          basic_daily_limit = EXCLUDED.basic_daily_limit,
          verified_daily_limit = EXCLUDED.verified_daily_limit,
          updated_at = now()
        RETURNING ${LIMITS_COLUMNS}
      `,
      [
        data.min_amount,
        data.max_amount,
        data.basic_daily_limit,
        data.verified_daily_limit,
      ],
    );

    const row = result.rows[0];
    if (!row) {
      throw new Error('Failed to save transaction limits');
    }

    return row;
  }
}
