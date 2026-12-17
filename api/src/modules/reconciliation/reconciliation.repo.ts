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
  difference_count: number;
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

const REPORT_COLUMNS = `
  id, biller_code, settlement_date::text AS settlement_date,
  created_by, settlement_count, matched_count, difference_count,
  created_at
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

  // PayLink side of one report: every payment the settlement file
  // names (whatever day it was created), plus completed payments
  // created on the settlement date (Africa/Cairo) for this biller,
  // so a completed payment missing from the file is still flagged.
  async listPaymentsForReport(input: {
    references: string[];
    settlementDate: string;
    billerCode: string | null;
  }): Promise<PayLinkPaymentSnapshot[]> {
    const result = await this.db.query<PayLinkPaymentSnapshot>(
      `
        SELECT reference, amount::text AS amount, status, biller_code
        FROM payments
        WHERE reference = ANY($1::text[])
           OR (
             status = 'completed'
             AND ($2::text IS NULL OR biller_code = $2)
             AND (created_at AT TIME ZONE 'Africa/Cairo')::date
                   = $3::date
           )
      `,
      [input.references, input.billerCode, input.settlementDate],
    );
    return result.rows;
  }

  async createReport(
    client: PoolClient,
    input: {
      billerCode: string | null;
      settlementDate: string;
      createdBy: string;
      settlementCount: number;
      matchedCount: number;
      differences: ReconciliationDifference[];
    },
  ): Promise<ReconciliationReportRow> {
    const report = await client.query<ReconciliationReportRow>(
      `
        INSERT INTO reconciliation_reports (
          biller_code, settlement_date, created_by,
          settlement_count, matched_count, difference_count
        )
        VALUES ($1, $2::date, $3, $4, $5, $6)
        RETURNING ${REPORT_COLUMNS}
      `,
      [
        input.billerCode,
        input.settlementDate,
        input.createdBy,
        input.settlementCount,
        input.matchedCount,
        input.differences.length,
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
