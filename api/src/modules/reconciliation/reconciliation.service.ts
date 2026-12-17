import type { AuthenticatedUser } from '../../lib/auth/auth.middleware';
import type { Database } from '../../lib/db';
import { AppError } from '../../lib/error/error';
import { AuditAction } from '../audit/audit.model';
import type { AuditWriter } from '../audit/audit.service';
import { logger } from '../../lib/logger/logger';
import { compareSettlement } from './reconciliation.compare';
import {
  CreateReconciliationReportDTO,
  CreateReconciliationReportDTOType,
} from './reconciliation.dto';
import {
  publishSettlementFileReceived,
  type SettlementFileReceivedPayload,
} from './reconciliation.events';
import {
  ReconciliationDifference,
  ReconciliationReportDTO,
} from './reconciliation.model';
import {
  ReconciliationItemRow,
  ReconciliationReportRow,
  ReconciliationRepository,
} from './reconciliation.repo';

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries
      .map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export class ReconciliationService {
  constructor(
    private readonly repository: ReconciliationRepository,
    private readonly database: Pick<Database, 'transaction'>,
    private readonly audit?: AuditWriter,
    private readonly publishSettlementEvent: (
      payload: SettlementFileReceivedPayload,
    ) => Promise<void> = publishSettlementFileReceived,
  ) {}

  // Producer (FR-26 architecture evolution): a support/admin upload is
  // recorded durably first, then published to Redis Streams after the
  // transaction commits. The Idempotency-Key is the event ID, so a
  // retry after a publish failure republishes the same event and the
  // consumer deduplicates it instead of creating a second report.
  async receiveSettlementFile(
    authUser: AuthenticatedUser,
    data: CreateReconciliationReportDTOType,
    eventId: string,
  ): Promise<{ eventId: string; status: 'accepted'; duplicate: boolean }> {
    this.assertStaff(authUser);
    const uploadedBy = {
      id: authUser.id,
      role: authUser.role as 'support' | 'admin',
    };
    const inserted = await this.database.transaction((client) =>
      this.repository.recordSettlementEvent(client, {
        eventId,
        uploadedBy: uploadedBy.id,
        uploadedByRole: uploadedBy.role,
        settlement: data,
      }),
    );
    if (!inserted) {
      const existing = await this.repository.findSettlementEvent(eventId);
      if (
        !existing ||
        existing.uploaded_by !== uploadedBy.id ||
        existing.uploaded_by_role !== uploadedBy.role ||
        stableStringify(existing.settlement) !== stableStringify(data)
      ) {
        throw new AppError(
          'Idempotency-Key was already used with a different settlement file',
          409,
        );
      }
    }
    try {
      await this.publishSettlementEvent({
        eventId,
        uploadedBy,
        settlement: data,
      });
    } catch (err) {
      logger.error('Failed to publish settlement file event', {
        eventId,
        error: err instanceof Error ? err.message : String(err),
      });
      throw new AppError(
        'Settlement file was recorded but could not be queued; retry with the same Idempotency-Key',
        503,
      );
    }
    try {
      await this.repository.markSettlementEventPublished(eventId);
    } catch (err) {
      // The event is already queued; a retry republishes and the
      // consumer deduplicates, so this must not fail the upload.
      logger.error('Failed to mark settlement event as published', {
        eventId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return { eventId, status: 'accepted', duplicate: !inserted };
  }

  // Consumer entry point. An event is trusted only when the durable
  // intake record exists and matches the uploader and payload exactly;
  // a forged Redis entry therefore cannot create a report or an audit
  // row under an invented support/admin identity.
  async processSettlementEvent(
    payload: SettlementFileReceivedPayload,
  ): Promise<ReconciliationReportDTO | null> {
    const recorded = await this.repository.findSettlementEvent(
      payload.eventId,
    );
    const recordedSettlement = recorded
      ? CreateReconciliationReportDTO.safeParse(recorded.settlement)
      : null;
    if (
      !recorded ||
      !recordedSettlement?.success ||
      recorded.uploaded_by !== payload.uploadedBy.id ||
      recorded.uploaded_by_role !== payload.uploadedBy.role ||
      stableStringify(recordedSettlement.data) !==
        stableStringify(payload.settlement)
    ) {
      throw new Error('Unrecorded or mismatched settlement file event');
    }
    return this.createReport(
      payload.uploadedBy,
      recordedSettlement.data,
      payload.eventId,
    );
  }

  // FR-26: compare one settlement file with PayLink's records and
  // store the difference report for support. Flagging only: no
  // payment is completed, failed or refunded here, so an Unknown
  // payment listed as paid (or a refunded one listed as paid)
  // waits for a human decision (brief sections 2.5 and 2.7 #7).
  async createReport(
    authUser: AuthenticatedUser,
    data: CreateReconciliationReportDTOType,
    eventId?: string,
  ): Promise<ReconciliationReportDTO | null> {
    if (authUser.role !== 'support' && authUser.role !== 'admin') {
      throw new AppError(
        'Only support or admin can run reconciliation',
        403,
      );
    }
    const billerCode = data.billerCode ?? null;
    const payments = await this.repository.listPaymentsForReport({
      references: data.entries.map((entry) => entry.reference),
      settlementDate: data.settlementDate,
      billerCode,
    });
    const result = compareSettlement(data.entries, payments);

    const report = await this.database.transaction(async (client) => {
      if (eventId && !(await this.repository.markEventProcessed(client, eventId))) {
        return null;
      }
      const created = await this.repository.createReport(client, {
        billerCode,
        settlementDate: data.settlementDate,
        createdBy: authUser.id,
        settlementCount: result.settlementCount,
        matchedCount: result.matchedCount,
        differences: result.differences,
      });
      // FR-25: running reconciliation is an admin action.
      await this.audit?.record(client, {
        actorId: authUser.id,
        actorRole: authUser.role,
        action: AuditAction.ReconciliationReportCreated,
        entityType: 'reconciliation_report',
        entityReference: created.id,
        amount: null,
        reason:
          `Settlement ${data.settlementDate}` +
          (billerCode ? ` for ${billerCode}` : '') +
          `: ${result.matchedCount} matched, ` +
          `${result.differences.length} differences`,
        metadata: {
          settlementCount: result.settlementCount,
          matchedCount: result.matchedCount,
          differenceCount: result.differences.length,
        },
      });
      return created;
    });

    return report ? this.toDTO(report, result.differences) : null;
  }

  async getReport(
    authUser: AuthenticatedUser,
    id: string,
  ): Promise<ReconciliationReportDTO> {
    this.assertStaff(authUser);
    const found = await this.repository.findReport(id);
    if (!found) {
      throw new AppError('Reconciliation report not found', 404);
    }
    return this.toDTO(
      found.report,
      found.items.map((item) => this.itemToDifference(item)),
    );
  }

  async listReports(
    authUser: AuthenticatedUser,
    limit: number,
  ): Promise<ReconciliationReportDTO[]> {
    this.assertStaff(authUser);
    const reports = await this.repository.listReports(limit);
    return reports.map((report) => this.toDTO(report, []));
  }

  private assertStaff(authUser: AuthenticatedUser): void {
    if (authUser.role !== 'support' && authUser.role !== 'admin') {
      throw new AppError(
        'Only support or admin can use reconciliation',
        403,
      );
    }
  }

  private itemToDifference(
    item: ReconciliationItemRow,
  ): ReconciliationDifference {
    return {
      reference: item.reference,
      differenceType: item.difference_type,
      settlementAmount: item.settlement_amount,
      settlementStatus: item.settlement_status,
      paylinkAmount: item.paylink_amount,
      paylinkStatus: item.paylink_status,
      detail: item.detail,
    };
  }

  private toDTO(
    report: ReconciliationReportRow,
    differences: ReconciliationDifference[],
  ): ReconciliationReportDTO {
    return {
      id: report.id,
      billerCode: report.biller_code,
      settlementDate: report.settlement_date,
      createdBy: report.created_by,
      settlementCount: report.settlement_count,
      matchedCount: report.matched_count,
      differenceCount: report.difference_count,
      differences,
      createdAt: report.created_at,
    };
  }
}
