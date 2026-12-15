import { Pool, PoolClient } from 'pg';
import { AppError } from '../../lib/error/error';
import { RefundPayment, RefundRequest, RefundRequestStatus } from './refund.model';

const REFUND_COLUMNS = `
  id, payment_id, user_id, amount::text AS amount, status,
  reason, rejection_reason, reviewed_by, created_at, reviewed_at
`;

export class RefundRepository {
  constructor(private readonly db: Pool) {}

  async findPayment(paymentId: string, client: PoolClient): Promise<RefundPayment | null> {
    const result = await client.query<RefundPayment>(
      `SELECT id, user_id, wallet_id, amount::text AS amount, fee_amount::text AS fee_amount, total_amount::text AS total_amount, status
       FROM payments WHERE id = $1`,
      [paymentId],
    );
    return result.rows[0] ?? null;
  }

  async findPaymentForUpdate(paymentId: string, client: PoolClient): Promise<RefundPayment | null> {
    const result = await client.query<RefundPayment>(
      `SELECT id, user_id, wallet_id, amount::text AS amount, fee_amount::text AS fee_amount, total_amount::text AS total_amount, status
       FROM payments WHERE id = $1 FOR UPDATE`,
      [paymentId],
    );
    return result.rows[0] ?? null;
  }

  async create(
    client: PoolClient,
    data: { payment_id: string; user_id: string; amount: string; reason: string | null },
  ): Promise<RefundRequest> {
    const result = await client.query<RefundRequest>(
      `INSERT INTO refund_requests (payment_id, user_id, amount, reason)
       VALUES ($1, $2, $3, $4) RETURNING ${REFUND_COLUMNS}`,
      [data.payment_id, data.user_id, data.amount, data.reason],
    );
    const request = result.rows[0];
    if (!request) throw new AppError('Failed to create refund request', 500, false);
    return request;
  }

  async findById(id: string, client: PoolClient): Promise<RefundRequest | null> {
    const result = await client.query<RefundRequest>(
      `SELECT ${REFUND_COLUMNS} FROM refund_requests WHERE id = $1`,
      [id],
    );
    return result.rows[0] ?? null;
  }

  async findByIdForUpdate(id: string, client: PoolClient): Promise<RefundRequest | null> {
    const result = await client.query<RefundRequest>(
      `SELECT ${REFUND_COLUMNS} FROM refund_requests WHERE id = $1 FOR UPDATE`,
      [id],
    );
    return result.rows[0] ?? null;
  }

  async updateReview(
    client: PoolClient,
    id: string,
    status: RefundRequestStatus.Approved | RefundRequestStatus.Rejected,
    reviewerId: string,
    reason: string | null,
  ): Promise<RefundRequest> {
    const result = await client.query<RefundRequest>(
      `UPDATE refund_requests
       SET status = $2, reviewed_by = $3, rejection_reason = $4, reviewed_at = NOW()
       WHERE id = $1 AND status = 'pending'
       RETURNING ${REFUND_COLUMNS}`,
      [id, status, reviewerId, reason],
    );
    const updated = result.rows[0];
    if (!updated) throw new AppError('Refund request changed while reviewing', 409);
    return updated;
  }

  async markPaymentRefunded(client: PoolClient, paymentId: string, reason: string): Promise<void> {
    const result = await client.query(
      `UPDATE payments SET status = 'refunded', updated_at = NOW() WHERE id = $1 AND status = 'completed'`,
      [paymentId],
    );
    if (result.rowCount !== 1) {
      throw new AppError('Payment is not completed and cannot be refunded', 409);
    }
    await client.query(
      `INSERT INTO payment_state_changes (payment_id, from_status, to_status, reason)
       VALUES ($1, 'completed', 'refunded', $2)`,
      [paymentId, reason],
    );
  }

  async insertAudit(
    client: PoolClient,
    data: { actor_id: string; action: string; entity: string; entity_id: string; details: string },
  ): Promise<void> {
    await client.query(
      `INSERT INTO audit_log (actor_id, action, entity, entity_id, details)
       VALUES ($1, $2, $3, $4, $5)`,
      [data.actor_id, data.action, data.entity, data.entity_id, data.details],
    );
  }

  async listForUser(userId: string, limit: number, offset: number, status?: RefundRequestStatus): Promise<RefundRequest[]> {
    const result = await this.db.query<RefundRequest>(
      `SELECT ${REFUND_COLUMNS} FROM refund_requests
       WHERE user_id = $1 AND ($4::text IS NULL OR status = $4)
       ORDER BY created_at DESC, id DESC LIMIT $2 OFFSET $3`,
      [userId, limit, offset, status ?? null],
    );
    return result.rows;
  }

  async listForSupport(limit: number, offset: number, status?: RefundRequestStatus): Promise<RefundRequest[]> {
    const result = await this.db.query<RefundRequest>(
      `SELECT ${REFUND_COLUMNS} FROM refund_requests
       WHERE ($3::text IS NULL OR status = $3)
       ORDER BY created_at ASC, id ASC LIMIT $1 OFFSET $2`,
      [limit, offset, status ?? null],
    );
    return result.rows;
  }
}
