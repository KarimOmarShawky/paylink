import { Pool, PoolClient } from 'pg';
import {
  PayLinkPaymentSnapshot,
  ReconciliationDifference,
} from './reconciliation.model';

export interface ReconciliationReportRow {
  id: string;
  biller_code: string | null;
  settlement_date: string;
  created_by: string | null;
  settlement_count: number;
  matched_count: number;
  resolved_count: number;
  difference_count: number;
  source_event_id: string | null;
  created_at: Date;
}

export interface ReconciliationItemRow {
  reference: string;
  difference_type: ReconciliationDifference['differenceType'];
  settlement_amount: string | null;
  settlement_status: string | null;
  paylink_amount: string | null;
  paylink_status: string | null;
  detail: string;
}

export interface SettlementEventRow {
  event_id: string;
  uploaded_by: string;
  uploaded_by_role: 'support' | 'admin';
  settlement: unknown;
  file_fingerprint: string | null;
  received_at: Date;
  published_at: Date | null;
  publish_attempts: number;
  next_publish_attempt_at: Date | null;
  publish_dead_at: Date | null;
  last_publish_error: string | null;
}

const SETTLEMENT_EVENT_COLUMNS = `
  event_id, uploaded_by, uploaded_by_role, settlement,
  file_fingerprint, received_at, published_at, publish_attempts,
  next_publish_attempt_at, publish_dead_at, last_publish_error
`;

const REPORT_COLUMNS = `
  id, biller_code, settlement_date::text AS settlement_date,
  created_by, settlement_count, matched_count, resolved_count,
  difference_count, source_event_id, created_at
`;

export class ReconciliationRepository {
  constructor(private readonly db: Pool) {}

  async markEventProcessed(client: PoolClient, eventId: string): Promise<boolean> {
    const result = await client.query(
      `INSERT INTO reconciliation_processed_events (event_id)
       VALUES ($1::uuid)
       ON CONFLICT (event_id) DO NOTHING
       RETURNING event_id`,
      [eventId],
    );
    return result.rowCount === 1;
  }

  // Durable intake record, written before the event is published.
  // The consumer only trusts events that match this row, so a forged
  // Redis entry cannot invent an uploader identity for the audit log.
  // Returns false when the event ID or the settlement-file
  // fingerprint already exists, so the same file uploaded under a
  // different Idempotency-Key is recognised as the same intake
  // instead of creating a second report.
  async recordSettlementEvent(
    client: PoolClient,
    input: {
      eventId: string;
      uploadedBy: string;
      uploadedByRole: 'support' | 'admin';
      settlement: unknown;
      fileFingerprint: string;
    },
  ): Promise<boolean> {
    const result = await client.query(
      `INSERT INTO reconciliation_settlement_events
         (event_id, uploaded_by, uploaded_by_role, settlement,
          file_fingerprint)
       VALUES ($1::uuid, $2::uuid, $3, $4::jsonb, $5)
       ON CONFLICT DO NOTHING
       RETURNING event_id`,
      [
        input.eventId,
        input.uploadedBy,
        input.uploadedByRole,
        JSON.stringify(input.settlement),
        input.fileFingerprint,
      ],
    );
    return result.rowCount === 1;
  }

  async findSettlementEvent(
    eventId: string,
  ): Promise<SettlementEventRow | null> {
    const result = await this.db.query<SettlementEventRow>(
      `SELECT ${SETTLEMENT_EVENT_COLUMNS}
         FROM reconciliation_settlement_events
        WHERE event_id = $1::uuid`,
      [eventId],
    );
    return result.rows[0] ?? null;
  }

  async findSettlementEventByFingerprint(
    fileFingerprint: string,
  ): Promise<SettlementEventRow | null> {
    const result = await this.db.query<SettlementEventRow>(
      `SELECT ${SETTLEMENT_EVENT_COLUMNS}
         FROM reconciliation_settlement_events
        WHERE file_fingerprint = $1`,
      [fileFingerprint],
    );
    return result.rows[0] ?? null;
  }

  // published_at is set only after Redis XADD succeeds. The next
  // attempt is pushed out by the unprocessed grace period so the
  // outbox relay does not republish a normally-processing event, but
  // still recovers one that was published and then lost/DLQed before
  // a report was created.
  async markSettlementEventPublished(
    eventId: string,
    unprocessedGraceSeconds = 300,
  ): Promise<void> {
    await this.db.query(
      `UPDATE reconciliation_settlement_events
          SET published_at = COALESCE(published_at, NOW()),
              publish_dead_at = NULL,
              last_publish_error = NULL,
              next_publish_attempt_at =
                NOW() + ($2::int * INTERVAL '1 second')
        WHERE event_id = $1::uuid`,
      [eventId, unprocessedGraceSeconds],
    );
  }

  // Records a publish failure with backoff. Once attempts reach the
  // cap the row is marked dead (publish_dead_at + last error) so the
  // failure is visible and queryable instead of the relay silently
  // giving up; a manual retry with the same Idempotency-Key resets it.
  async recordSettlementPublishFailure(
    eventId: string,
    delaySeconds: number,
    countAttempt = true,
    maxAttempts?: number,
    error?: string,
  ): Promise<void> {
    await this.db.query(
      `UPDATE reconciliation_settlement_events
          SET publish_attempts =
                publish_attempts + CASE WHEN $3::boolean THEN 1 ELSE 0 END,
              last_publish_error = COALESCE($5, last_publish_error),
              publish_dead_at = CASE
                WHEN $4::int IS NOT NULL
                 AND publish_attempts
                       + CASE WHEN $3::boolean THEN 1 ELSE 0 END >= $4::int
                THEN COALESCE(publish_dead_at, NOW())
                ELSE publish_dead_at
              END,
              next_publish_attempt_at =
                NOW() + ($2::int * INTERVAL '1 second')
        WHERE event_id = $1::uuid`,
      [eventId, delaySeconds, countAttempt, maxAttempts ?? null, error ?? null],
    );
  }

  // Rows whose relay crashed after claiming the final attempt never
  // get a failure record; mark them dead once their lease expires so
  // they surface instead of sitting unprocessed forever.
  async markExhaustedSettlementEventsDead(
    maxAttempts: number,
  ): Promise<number> {
    const result = await this.db.query(
      `UPDATE reconciliation_settlement_events event
          SET publish_dead_at = NOW(),
              last_publish_error = COALESCE(
                last_publish_error,
                'Settlement outbox relay attempts exhausted'
              )
        WHERE event.publish_attempts >= $1::int
          AND event.publish_dead_at IS NULL
          AND (
            event.next_publish_attempt_at IS NULL
            OR event.next_publish_attempt_at <= NOW()
          )
          AND NOT EXISTS (
            SELECT 1
              FROM reconciliation_processed_events processed
             WHERE processed.event_id = event.event_id
          )`,
      [maxAttempts],
    );
    return result.rowCount ?? 0;
  }

  // Manual retry of a dead intake: clear the dead state so the
  // upload path and relay can publish it again.
  async resetDeadSettlementEvent(eventId: string): Promise<void> {
    await this.db.query(
      `UPDATE reconciliation_settlement_events
          SET publish_attempts = 0,
              publish_dead_at = NULL,
              last_publish_error = NULL,
              next_publish_attempt_at = NULL
        WHERE event_id = $1::uuid AND publish_dead_at IS NOT NULL`,
      [eventId],
    );
  }

  // Outbox relay claim. Rows are leased with SKIP LOCKED so several
  // API instances do not publish the same intake at once; a crashed
  // relay's lease expires and another instance retries. An event is
  // eligible when it was never XADDed, or when it was XADDed but no
  // processed marker/report exists after the grace period. Attempts
  // are capped so a poison event cannot loop forever; a manual retry
  // with the same Idempotency-Key can still republish it.
  async claimSettlementEventsForPublish(
    client: PoolClient,
    input: {
      limit: number;
      maxAttempts: number;
      unprocessedGraceSeconds: number;
      leaseSeconds: number;
    },
  ): Promise<SettlementEventRow[]> {
    const result = await client.query<SettlementEventRow>(
      `
        WITH candidates AS (
          SELECT event.event_id
            FROM reconciliation_settlement_events event
           WHERE event.publish_attempts < $2::int
             AND event.publish_dead_at IS NULL
             AND (
               event.next_publish_attempt_at IS NULL
               OR event.next_publish_attempt_at <= NOW()
             )
             AND NOT EXISTS (
               SELECT 1
                 FROM reconciliation_processed_events processed
                WHERE processed.event_id = event.event_id
             )
             AND (
               event.published_at IS NULL
               OR event.received_at <=
                    NOW() - ($3::int * INTERVAL '1 second')
             )
           ORDER BY event.received_at ASC
           LIMIT $1::int
           FOR UPDATE SKIP LOCKED
        )
        UPDATE reconciliation_settlement_events event
           SET publish_attempts = event.publish_attempts + 1,
               next_publish_attempt_at =
                 NOW() + ($4::int * INTERVAL '1 second')
          FROM candidates
         WHERE event.event_id = candidates.event_id
        RETURNING event.event_id, event.uploaded_by,
                  event.uploaded_by_role, event.settlement,
                  event.file_fingerprint, event.received_at,
                  event.published_at, event.publish_attempts,
                  event.next_publish_attempt_at,
                  event.publish_dead_at, event.last_publish_error
      `,
      [
        input.limit,
        input.maxAttempts,
        input.unprocessedGraceSeconds,
        input.leaseSeconds,
      ],
    );
    return result.rows;
  }

  // PayLink side of one biller's report:
  // - every payment named by the file, whatever its biller/date, so a
  //   reference belonging to another biller is flagged, not matched;
  // - completed payments for this biller created on the settlement
  //   date (Africa/Cairo), so one missing from the file is flagged;
  // - Unknown payments for this biller created on the settlement
  //   date (Africa/Cairo), so absence is at least flagged. Whether
  //   absence also resolves them as failed is decided by the
  //   service/compare gate (complete, non-empty, past-date file):
  //   absence from that day's complete file is the brief 2.5
  //   evidence that the biller did not receive them. An Unknown
  //   payment created on another date is never resolved by absence
  //   from this file, because a daily file only lists that day's
  //   receipts; it can still be resolved by an explicit entry.
  // Runs on the caller's transaction client when given, so the
  // comparison snapshot and the report share one transaction.
  async listPaymentsForReport(
    input: {
      references: string[];
      settlementDate: string;
      billerCode: string;
    },
    client?: PoolClient,
  ): Promise<PayLinkPaymentSnapshot[]> {
    const executor = client ?? this.db;
    const result = await executor.query<PayLinkPaymentSnapshot>(
      `
        SELECT reference, amount::text AS amount, status, biller_code
        FROM payments
        WHERE reference = ANY($1::text[])
           OR (
             lower(biller_code) = lower($2)
             AND (created_at AT TIME ZONE 'Africa/Cairo')::date
                   = $3::date
             AND status IN ('completed', 'unknown')
           )
      `,
      [input.references, input.billerCode, input.settlementDate],
    );
    return result.rows;
  }

  async createReport(
    client: PoolClient,
    input: {
      billerCode: string;
      settlementDate: string;
      createdBy: string;
      settlementCount: number;
      matchedCount: number;
      resolvedCount: number;
      sourceEventId: string;
      differences: ReconciliationDifference[];
    },
  ): Promise<ReconciliationReportRow> {
    const report = await client.query<ReconciliationReportRow>(
      `
        INSERT INTO reconciliation_reports (
          biller_code, settlement_date, created_by,
          settlement_count, matched_count, resolved_count,
          difference_count, source_event_id
        )
        VALUES ($1, $2::date, $3, $4, $5, $6, $7, $8::uuid)
        RETURNING ${REPORT_COLUMNS}
      `,
      [
        input.billerCode,
        input.settlementDate,
        input.createdBy,
        input.settlementCount,
        input.matchedCount,
        input.resolvedCount,
        input.differences.length,
        input.sourceEventId,
      ],
    );
    const row = report.rows[0];
    if (!row) {
      throw new Error('Failed to create reconciliation report');
    }
    for (const difference of input.differences) {
      await client.query(
        `
          INSERT INTO reconciliation_items (
            report_id, reference, difference_type,
            settlement_amount, settlement_status,
            paylink_amount, paylink_status, detail
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        `,
        [
          row.id,
          difference.reference,
          difference.differenceType,
          difference.settlementAmount,
          difference.settlementStatus,
          difference.paylinkAmount,
          difference.paylinkStatus,
          difference.detail,
        ],
      );
    }
    return row;
  }

  async findReport(
    id: string,
  ): Promise<{
    report: ReconciliationReportRow;
    items: ReconciliationItemRow[];
  } | null> {
    const report = await this.db.query<ReconciliationReportRow>(
      `SELECT ${REPORT_COLUMNS} FROM reconciliation_reports WHERE id = $1`,
      [id],
    );
    const row = report.rows[0];
    if (!row) return null;
    const items = await this.db.query<ReconciliationItemRow>(
      `
        SELECT
          reference, difference_type,
          settlement_amount::text AS settlement_amount,
          settlement_status,
          paylink_amount::text AS paylink_amount,
          paylink_status, detail
        FROM reconciliation_items
        WHERE report_id = $1
        ORDER BY created_at ASC, reference ASC
      `,
      [id],
    );
    return { report: row, items: items.rows };
  }

  async recordResolutions(
    client: PoolClient,
    input: {
      eventId: string;
      reportId: string;
      resolutions: Array<{
        reference: string;
        outcome: 'completed' | 'failed';
      }>;
    },
  ): Promise<void> {
    for (const resolution of input.resolutions) {
      await client.query(
        `INSERT INTO reconciliation_resolutions
           (event_id, report_id, reference, outcome)
         VALUES ($1::uuid, $2::uuid, $3, $4)
         ON CONFLICT (event_id, reference) DO NOTHING`,
        [input.eventId, input.reportId, resolution.reference, resolution.outcome],
      );
    }
  }

  async listUnnotifiedResolutions(
    eventId: string,
  ): Promise<Array<{ reference: string; outcome: 'completed' | 'failed' }>> {
    const result = await this.db.query<{
      reference: string;
      outcome: 'completed' | 'failed';
    }>(
      `SELECT reference, outcome
         FROM reconciliation_resolutions
        WHERE event_id = $1::uuid AND notified_at IS NULL
        ORDER BY reference ASC`,
      [eventId],
    );
    return result.rows;
  }

  async listAllUnnotifiedResolutions(
    limit = 50,
  ): Promise<
    Array<{
      event_id: string;
      reference: string;
      outcome: 'completed' | 'failed';
    }>
  > {
    const result = await this.db.query<{
      event_id: string;
      reference: string;
      outcome: 'completed' | 'failed';
    }>(
      `SELECT event_id, reference, outcome
         FROM reconciliation_resolutions
        WHERE notified_at IS NULL
        ORDER BY created_at ASC, reference ASC
        LIMIT $1::int`,
      [limit],
    );
    return result.rows;
  }

  async markResolutionNotified(
    eventId: string,
    reference: string,
  ): Promise<void> {
    await this.db.query(
      `UPDATE reconciliation_resolutions
          SET notified_at = COALESCE(notified_at, NOW())
        WHERE event_id = $1::uuid AND reference = $2`,
      [eventId, reference],
    );
  }

  async findReportBySourceEvent(
    eventId: string,
  ): Promise<{
    report: ReconciliationReportRow;
    items: ReconciliationItemRow[];
  } | null> {
    const report = await this.db.query<ReconciliationReportRow>(
      `SELECT ${REPORT_COLUMNS}
         FROM reconciliation_reports
        WHERE source_event_id = $1::uuid`,
      [eventId],
    );
    const row = report.rows[0];
    if (!row) return null;
    return this.findReport(row.id);
  }

  async listReports(limit: number): Promise<ReconciliationReportRow[]> {
    const result = await this.db.query<ReconciliationReportRow>(
      `
        SELECT ${REPORT_COLUMNS}
        FROM reconciliation_reports
        ORDER BY created_at DESC
        LIMIT $1
      `,
      [limit],
    );
    return result.rows;
  }
}
