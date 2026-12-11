import { AppError } from '../../lib/error/error';
import { Pool, PoolClient } from 'pg';
import { DbExecutor } from '../../lib/db';
import {
  BalanceBucket,
  LedgerEntry,
  LedgerEntryType,
  WalletBalance,
} from './ledger.model';

const LEDGER_COLUMNS = `
  id,
  wallet_id,
  type,
  bucket,
  amount::text AS amount,
  reference,
  created_at
`;

export class LedgerRepository {
  constructor(private readonly db: Pool) {}

  async insertEntry(
    client: PoolClient,
    data: {
      wallet_id: string;
      type: LedgerEntryType;
      bucket: BalanceBucket;
      amount: string;
      reference: string | null;
    },
  ): Promise<LedgerEntry> {
    const result = await client.query<LedgerEntry>(
      `
        INSERT INTO ledger_entries (
          wallet_id,
          type,
          bucket,
          amount,
          reference
        )
        VALUES ($1, $2, $3, $4, $5)
        RETURNING ${LEDGER_COLUMNS}
      `,
      [data.wallet_id, data.type, data.bucket, data.amount, data.reference],
    );

    const entry = result.rows[0];

    if (!entry) {
      throw new AppError('Failed to create ledger entry', 500, false);
    }

    return entry;
  }

  async getBalance(
    walletId: string,
    executor: DbExecutor = this.db,
  ): Promise<WalletBalance> {
    const result = await executor.query<WalletBalance>(
      `
        SELECT
          COALESCE(
            SUM(amount) FILTER (WHERE bucket = 'available'),
            0
          )::numeric(19, 2)::text AS available,
          COALESCE(
            SUM(amount) FILTER (WHERE bucket = 'held'),
            0
          )::numeric(19, 2)::text AS held
        FROM ledger_entries
        WHERE wallet_id = $1
      `,
      [walletId],
    );

    return result.rows[0] ?? { available: '0.00', held: '0.00' };
  }

  async listHistory(
    walletId: string,
    limit: number,
    offset: number,
  ): Promise<LedgerEntry[]> {
    const result = await this.db.query<LedgerEntry>(
      `
        SELECT ${LEDGER_COLUMNS}
        FROM ledger_entries
        WHERE wallet_id = $1
        ORDER BY created_at DESC, id DESC
        LIMIT $2
        OFFSET $3
      `,
      [walletId, limit, offset],
    );

    return result.rows;
  }
}
