import { Pool, PoolClient } from 'pg';
import { RefundPayment, RefundRequest, RefundRequestStatus } from './refund.model';

const REFUND_COLUMNS = `
  id, payment_id, user_id, amount::text AS amount, status,
  rejection_reason, reviewed_by, created_at, reviewed_at
`;

export class RefundRepository {
  constructor(private readonly db: Pool) {}

  async findPaymentForUpdate(paymentId: string, client: PoolClient): Promise<RefundPayment | null> {
    const result = await client.query<RefundPayment>(
      `SELECT id, user_id, wallet_id, total_amount::text AS total_amount, status
       FROM payments WHERE id = $1 FOR UPDATE`,
      [paymentId],
    );
    return result.rows[0] ?? null;
  }

  async create(
    client: PoolClient,
    data: { payment_id: string; user_id: string; amount: string },
  ): Promise<RefundRequest> {
    const result = await client.query<RefundRequest>(
      `INSERT INTO refund_requests (payment_id, user_id, amount)
       VALUES ($1, $2, $3) RETURNING ${REFUND_COLUMNS}`,
      [data.payment_id, data.user_id, data.amount],
    );
    const request = result.rows[0];
    if (!request) throw new Error('Failed to create refund request');
    return request;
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
       WHERE id = $1 AND status = 'Pending'
       RETURNING ${REFUND_COLUMNS}`,
      [id, status, reviewerId, reason],
    );
    const updated = result.rows[0];
    if (!updated) throw new Error('Refund request changed while reviewing');
    return updated;
  }

  async listForUser(userId: string): Promise<RefundRequest[]> {
    const result = await this.db.query<RefundRequest>(
      `SELECT ${REFUND_COLUMNS} FROM refund_requests WHERE user_id = $1 ORDER BY created_at DESC`,
      [userId],
    );
    return result.rows;
  }

  async listPending(): Promise<RefundRequest[]> {
    const result = await this.db.query<RefundRequest>(
      `SELECT ${REFUND_COLUMNS} FROM refund_requests WHERE status = 'Pending' ORDER BY created_at ASC`,
    );
    return result.rows;
  }
}
