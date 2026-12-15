import { Pool } from 'pg';

export type CallbackClaim =
  /** This delivery won the claim and must settle the payment. */
  | { kind: 'claimed' }
  /** Same callback_id already settled: ignore this duplicate. */
  | { kind: 'duplicate-processed'; outcome: string; transactionId: string }
  /** Same callback_id is being settled right now: ask provider to retry. */
  | { kind: 'duplicate-processing'; outcome: string; transactionId: string };

/**
 * Persistence for asynchronous biller callbacks (FR-14). The
 * UNIQUE(provider, callback_id) constraint in 004_biller_catalog.sql is
 * the lock: exactly one delivery of a callback can claim it, so a
 * duplicated "success" can never settle (charge/refund) twice.
 */
export class BillerCallbackRepository {
  constructor(private readonly db: Pool) {}

  async claim(
    provider: string,
    callbackId: string,
    transactionId: string,
    outcome: 'success' | 'failed',
    payload: unknown,
  ): Promise<CallbackClaim> {
    const inserted = await this.db.query(
      `INSERT INTO biller_callbacks
         (provider, callback_id, transaction_id, outcome, status, payload)
       VALUES ($1, $2, $3, $4, 'processing', $5::jsonb)
       ON CONFLICT (provider, callback_id) DO NOTHING
       RETURNING id`,
      [provider, callbackId, transactionId, outcome, JSON.stringify(payload ?? {})],
    );
    if (inserted.rows[0]) return { kind: 'claimed' };

    // The row exists. A previous attempt that failed to settle may be
    // claimed again by this retry; a processed/processing row may not.
    const reclaimed = await this.db.query(
      `UPDATE biller_callbacks
          SET status = 'processing', transaction_id = $3, outcome = $4,
              payload = $5::jsonb, processed_at = NULL
        WHERE provider = $1 AND callback_id = $2 AND status = 'failed'
        RETURNING id`,
      [provider, callbackId, transactionId, outcome, JSON.stringify(payload ?? {})],
    );
    if (reclaimed.rows[0]) return { kind: 'claimed' };

    const existing = await this.db.query<{
      status: string;
      outcome: string;
      transaction_id: string;
    }>(
      `SELECT status, outcome, transaction_id FROM biller_callbacks
        WHERE provider = $1 AND callback_id = $2 LIMIT 1`,
      [provider, callbackId],
    );
    const row = existing.rows[0];
    if (!row) {
      // Row vanished between insert and select (should not happen):
      // treat as in-flight so the provider retries instead of us
      // settling without a claim.
      return { kind: 'duplicate-processing', outcome, transactionId };
    }
    return row.status === 'processed'
      ? { kind: 'duplicate-processed', outcome: row.outcome, transactionId: row.transaction_id }
      : { kind: 'duplicate-processing', outcome: row.outcome, transactionId: row.transaction_id };
  }

  async markProcessed(provider: string, callbackId: string): Promise<void> {
    await this.db.query(
      `UPDATE biller_callbacks
          SET status = 'processed', processed_at = NOW()
        WHERE provider = $1 AND callback_id = $2`,
      [provider, callbackId],
    );
  }

  async markFailed(provider: string, callbackId: string): Promise<void> {
    await this.db.query(
      `UPDATE biller_callbacks SET status = 'failed'
        WHERE provider = $1 AND callback_id = $2`,
      [provider, callbackId],
    );
  }
}
