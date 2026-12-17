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
  received_at: Date;
  published_at: Date | null;
  publish_attempts: number;
  next_publish_attempt_at: Date | null;
}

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
  async recordSettlementEvent(
    client: PoolClient,
    input: {
      eventId: string;
      uploadedBy: string;
      uploadedByRole: 'support' | 'admin';
      settlement: unknown;
    },
  ): Promise<boolean> {
    const result = await client.query(
      `INSERT INTO reconciliation_settlement_events
         (event_id, uploaded_by, uploaded_by_role, settlement)
       VALUES ($1::uuid, $2::uuid, $3, $4::jsonb)
       ON CONFLICT (event_id) DO NOTHING
       RETURNING event_id`,
      [
        input.eventId,
        input.uploadedBy,
        input.uploadedByRole,
        JSON.stringify(input.settlement),
      ],
    );
    return result.rowCount === 1;
  }

  async findSettlementEvent(
    eventId: string,
  ): Promise<SettlementEventRow | null> {
    const result = await this.db.query<SettlementEventRow>(
      `SELECT event_id, uploaded_by, uploaded_by_role, settlement,
              published_at
         FROM reconciliation_settlement_events
        WHERE event_id = $1::uuid`,
      [eventId],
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
              next_publish_attempt_at =
                NOW() + ($2::int * INTERVAL '1 second')
        WHERE event_id = $1::uuid`,
      [eventId, unprocessedGraceSeconds],
    );
  }

  async recordSettlementPublishFailure(
    eventId: string,
    delaySeconds: number,
    countAttempt = true,
  ): Promise<void> {
    await this.db.query(
      `UPDATE reconciliation_settlement_events
          SET publish_attempts =
                publish_attempts + CASE WHEN $3::boolean THEN 1 ELSE 0 END,
              next_publish_attempt_at =
                NOW() + ($2::int * INTERVAL '1 second')
        WHERE event_id = $1::uuid`,
      [eventId, delaySeconds, countAttempt],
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
                  event.received_at, event.published_at,
                  event.publish_attempts,
                  event.next_publish_attempt_at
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
  // - Unknown payments for this biller created on/before the
  //   settlement date, so absence from the complete daily file can
  //   resolve them as failed under brief 2.5. Unknown payments from
  //   other billers or created after the settlement date are out of
  //   scope and are never touched by this file.
  async listPaymentsForReport(input: {
    references: string[];
    settlementDate: string;
    billerCode: string;
  }): Promise<PayLinkPaymentSnapshot[]> {
    const result = await this.db.query<PayLinkPaymentSnapshot>(
      `
        SELECT reference, amount::text AS amount, status, biller_code
        FROM payments
        WHERE reference = ANY($1::text[])
           OR (
             lower(biller_code) = lower($2)
             AND (
               (
                 status = 'completed'
                 AND (created_at AT TIME ZONE 'Africa/Cairo')::date
                       = $3::date
               )
               OR (
                 status = 'unknown'
                 AND (created_at AT TIME ZONE 'Africa/Cairo')::date
                       <= $3::date
               )
             )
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
