import { AppError } from '../../lib/error/error';
import { Pool, PoolClient } from 'pg';
import { DbExecutor } from '../../lib/db';
import {
  Payer,
  Payment,
  PaymentStateChange,
  PaymentStatus,
} from './payments.model';

const PAYMENT_COLUMNS = `
  id,
  reference,
  user_id,
  wallet_id,
  biller_code,
  service_code,
  bill_reference,
  amount::text AS amount,
  fee_amount::text AS fee_amount,
  agent_id,
  commission_amount::text AS commission_amount,
  total_amount::text AS total_amount,
  status,
  idempotency_key,
  failure_reason,
  unknown_since,
  requery_attempts,
  next_requery_at,
  created_at,
  updated_at
`;

const STATE_CHANGE_COLUMNS = `
  id,
  sequence::text AS sequence,
  payment_id,
  from_status,
  to_status,
  reason,
  created_at
`;

export class PaymentsRepository {
  constructor(private readonly db: Pool) {}

  async create(
    client: PoolClient,
    data: {
      reference: string;
      user_id: string;
      wallet_id: string;
      biller_code: string;
      service_code: string;
      bill_reference: string;
      amount: string;
      fee_amount: string;
      agent_id: string | null;
      commission_amount: string;
      total_amount: string;
      idempotency_key: string;
    },
  ): Promise<Payment> {
    const result = await client.query<Payment>(
      `
        INSERT INTO payments (
          reference,
          user_id,
          wallet_id,
          biller_code,
          service_code,
          bill_reference,
          amount,
          fee_amount,
          agent_id,
          commission_amount,
          total_amount,
          status,
          idempotency_key
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
        RETURNING ${PAYMENT_COLUMNS}
      `,
      [
        data.reference,
        data.user_id,
        data.wallet_id,
        data.biller_code,
        data.service_code,
        data.bill_reference,
        data.amount,
        data.fee_amount,
        data.agent_id,
        data.commission_amount,
        data.total_amount,
        PaymentStatus.Initiated,
        data.idempotency_key,
      ],
    );

    const payment = result.rows[0];
    if (!payment) {
      throw new AppError('Failed to create payment', 500, false);
    }
    return payment;
  }

  // FR-10 at the database level: one payment per user + idempotency key,
  // even if the Redis response cache has expired or was cleared.
  async findByIdempotencyKey(
    userId: string,
    idempotencyKey: string,
    executor: DbExecutor = this.db,
  ): Promise<Payment | null> {
    const result = await executor.query<Payment>(
      `
        SELECT ${PAYMENT_COLUMNS}
        FROM payments
        WHERE user_id = $1 AND idempotency_key = $2
        LIMIT 1
      `,
      [userId, idempotencyKey],
    );
    return result.rows[0] ?? null;
  }

  async findByReference(
    reference: string,
    executor: DbExecutor = this.db,
  ): Promise<Payment | null> {
    const result = await executor.query<Payment>(
      `
        SELECT ${PAYMENT_COLUMNS}
        FROM payments
        WHERE reference = $1
        LIMIT 1
      `,
      [reference],
    );
    return result.rows[0] ?? null;
  }

  async findByReferenceForUpdate(
    reference: string,
    client: PoolClient,
  ): Promise<Payment | null> {
    const result = await client.query<Payment>(
      `
        SELECT ${PAYMENT_COLUMNS}
        FROM payments
        WHERE reference = $1
        LIMIT 1
        FOR UPDATE
      `,
      [reference],
    );
    return result.rows[0] ?? null;
  }

  // The WHERE status = $from guard means a transition only lands if the
  // payment is still in the expected state, so a duplicate callback or a
  // second settle attempt cannot move it twice.
  async updateStatus(
    client: PoolClient,
    paymentId: string,
    from: PaymentStatus,
    to: PaymentStatus,
    failureReason: string | null = null,
    unknownSchedule?: { unknownSince: Date; nextRequeryAt: Date | null },
  ): Promise<Payment | null> {
    const result = await client.query<Payment>(
      `
        UPDATE payments
        SET
          status = $1,
          failure_reason = COALESCE($2, failure_reason),
          unknown_since = CASE
            WHEN $5::timestamptz IS NOT NULL
              THEN COALESCE(unknown_since, $5::timestamptz)
            ELSE unknown_since
          END,
          next_requery_at = CASE
            WHEN $5::timestamptz IS NOT NULL THEN $6::timestamptz
            WHEN $1 <> 'unknown' THEN NULL
            ELSE next_requery_at
          END,
          updated_at = NOW()
        WHERE id = $3 AND status = $4
        RETURNING ${PAYMENT_COLUMNS}
      `,
      [
        to,
        failureReason,
        paymentId,
        from,
        unknownSchedule?.unknownSince ?? null,
        unknownSchedule?.nextRequeryAt ?? null,
      ],
    );
    return result.rows[0] ?? null;
  }

  // Recovery sweep: payments whose process died (or whose biller call
  // hung) after the hold, still sitting in sent_to_biller/funds_held
  // past the stuck threshold. No lock here; the service re-checks each
  // row under the wallet-then-payment lock order before moving it.
  async findStuckPayments(
    stuckBefore: Date,
    limit: number,
  ): Promise<Payment[]> {
    const result = await this.db.query<Payment>(
      `
        SELECT ${PAYMENT_COLUMNS}
        FROM payments
        WHERE status IN ('sent_to_biller', 'funds_held')
          AND updated_at <= $1
        ORDER BY updated_at ASC
        LIMIT $2
      `,
      [stuckBefore, limit],
    );
    return result.rows;
  }

  // Unknown payments whose next 1/5/15 minute re-query is due.
  async findDueUnknownRequeries(now: Date, limit: number): Promise<Payment[]> {
    const result = await this.db.query<Payment>(
      `
        SELECT ${PAYMENT_COLUMNS}
        FROM payments
        WHERE status = 'unknown'
          AND next_requery_at IS NOT NULL
          AND next_requery_at <= $1
        ORDER BY next_requery_at ASC
        LIMIT $2
      `,
      [now, limit],
    );
    return result.rows;
  }

  // Record one finished re-query that still got no answer: bump the
  // attempt counter and schedule the next delay (or clear it when the
  // schedule is exhausted and the payment waits for reconciliation).
  async recordRequeryAttempt(
    client: PoolClient,
    paymentId: string,
    attempts: number,
    nextRequeryAt: Date | null,
  ): Promise<Payment | null> {
    const result = await client.query<Payment>(
      `
        UPDATE payments
        SET
          requery_attempts = $1,
          next_requery_at = $2,
          updated_at = NOW()
        WHERE id = $3 AND status = 'unknown'
        RETURNING ${PAYMENT_COLUMNS}
      `,
      [attempts, nextRequeryAt, paymentId],
    );
    return result.rows[0] ?? null;
  }

  async insertStateChange(
    client: PoolClient,
    data: {
      payment_id: string;
      from_status: PaymentStatus | null;
      to_status: PaymentStatus;
      reason: string | null;
    },
  ): Promise<PaymentStateChange> {
    const result = await client.query<PaymentStateChange>(
      `
        INSERT INTO payment_state_changes (
          payment_id,
          from_status,
          to_status,
          reason
        )
        VALUES ($1, $2, $3, $4)
        RETURNING ${STATE_CHANGE_COLUMNS}
      `,
      [data.payment_id, data.from_status, data.to_status, data.reason],
    );

    const change = result.rows[0];
    if (!change) {
      throw new AppError('Failed to record payment state change', 500, false);
    }
    return change;
  }

  async listStateChanges(paymentId: string): Promise<PaymentStateChange[]> {
    const result = await this.db.query<PaymentStateChange>(
      `
        SELECT ${STATE_CHANGE_COLUMNS}
        FROM payment_state_changes
        WHERE payment_id = $1
        ORDER BY sequence ASC
      `,
      [paymentId],
    );
    return result.rows;
  }

  async getPayerForUpdate(
    userId: string,
    client: PoolClient,
  ): Promise<Payer | null> {
    const result = await client.query<Payer>(
      `
        SELECT id, role, verification_level, status, blocked_until
        FROM users
        WHERE id = $1
        LIMIT 1
        FOR UPDATE
      `,
      [userId],
    );
    return result.rows[0] ?? null;
  }

  // FR-19 velocity: payments this account started inside the
  // window, excluding the payment being created and rejected
  // attempts (which never took money, so they must not extend a
  // block). Runs on the transaction client under the wallet/user
  // row locks, so concurrent payments are counted one by one.
  async countRecentPayments(
    client: PoolClient,
    userId: string,
    excludePaymentId: string,
    since: Date,
  ): Promise<number> {
    const result = await client.query<{ count: string }>(
      `
        SELECT COUNT(*)::text AS count
        FROM payments
        WHERE user_id = $1
          AND id <> $2
          AND status <> 'rejected'
          AND created_at >= $3
      `,
      [userId, excludePaymentId, since],
    );
    return Number(result.rows[0]?.count ?? '0');
  }

  // FR-19: block the account until the velocity block expires. The
  // existing blocked-account check in the payment flow rejects new
  // payments while blocked_until is in the future.
  async blockUserForVelocity(
    client: PoolClient,
    userId: string,
    blockedUntil: Date,
    reason: string,
  ): Promise<void> {
    await client.query(
      `
        UPDATE users
        SET status = 'blocked',
            blocked_until = $2,
            block_reason = $3,
            updated_at = NOW()
        WHERE id = $1
      `,
      [userId, blockedUntil, reason],
    );
  }

  // FR-18 daily total: bill amounts only (not fees), Egypt calendar day,
  // ignoring payments that never took money.
  async sumToday(
    userId: string,
    client: PoolClient,
    excludePaymentId: string,
  ): Promise<string> {
    const result = await client.query<{ total: string }>(
      `
        SELECT COALESCE(SUM(amount), 0)::text AS total
        FROM payments
        WHERE user_id = $1
          AND id <> $2
          AND status NOT IN ('rejected', 'failed', 'refunded')
          AND created_at >= (
            date_trunc('day', NOW() AT TIME ZONE 'Africa/Cairo')
            AT TIME ZONE 'Africa/Cairo'
          )
      `,
      [userId, excludePaymentId],
    );
    return result.rows[0]?.total ?? '0';
  }
}
