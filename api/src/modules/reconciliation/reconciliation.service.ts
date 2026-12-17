import type { AuthenticatedUser } from '../../lib/auth/auth.middleware';
import type { Database } from '../../lib/db';
import { AppError } from '../../lib/error/error';
import { AuditAction } from '../audit/audit.model';
import type { AuditWriter } from '../audit/audit.service';
import { compareSettlement } from './reconciliation.compare';
import { CreateReconciliationReportDTOType } from './reconciliation.dto';
import {
  ReconciliationDifference,
  ReconciliationReportDTO,
} from './reconciliation.model';
import {
  ReconciliationItemRow,
  ReconciliationReportRow,
  ReconciliationRepository,
} from './reconciliation.repo';

export class ReconciliationService {
  constructor(
    private readonly repository: ReconciliationRepository,
    private readonly database: Pick<Database, 'transaction'>,
    private readonly audit?: AuditWriter,
  ) {}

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
  ): Promise<ReconciliationReportDTO | null> {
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
        'Only support or admin can view reconciliation reports',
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
