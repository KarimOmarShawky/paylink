import { createHash } from 'crypto';
import type { PoolClient } from 'pg';
import type { AuthenticatedUser } from '../../lib/auth/auth.middleware';
import type { Database } from '../../lib/db';
import { AppError } from '../../lib/error/error';
import { AuditAction } from '../audit/audit.model';
import type { AuditWriter } from '../audit/audit.service';
import { logger } from '../../lib/logger/logger';
import { toPiasters } from '../../lib/money';
import type { Payment } from '../payments/payments.model';
import type { ReconciliationResolutionResult } from '../payments/payments.service';
import { compareSettlement } from './reconciliation.compare';
import {
  cairoToday,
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

// Payment Processing owns money/state. Reconciliation only asks it to
// settle an Unknown payment inside the report transaction (ADR-003
// public interface, ADR-004 save result before notifying).
export interface UnknownPaymentResolver {
  resolveUnknownInTransaction(
    client: PoolClient,
    actor: { id: string; role: 'support' | 'admin' },
    reference: string,
    outcome: 'completed' | 'failed',
    expected: { billerCode: string; amount?: string; reason: string },
  ): Promise<ReconciliationResolutionResult>;
  notifyReconciliationSettled(payment: Payment): Promise<void>;
  notifyReconciliationSettledByReference(reference: string): Promise<void>;
}

export interface ReconciliationServiceOptions {
  resolver?: UnknownPaymentResolver;
  billerExists?: (billerCode: string) => Promise<boolean>;
  relayMaxAttempts?: number;
  relayUnprocessedGraceSeconds?: number;
  relayLeaseSeconds?: number;
}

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

// Identity of one settlement file, independent of the
// Idempotency-Key: same biller, date, completeness attestation and
// entries (in any order) is the same file, so re-uploading it under
// a new key returns the original intake/report instead of a second
// report. A corrected file (different entries or attestation) has a
// different fingerprint and is processed as a new file; Unknown
// resolution itself stays idempotent through payment state.
export function settlementFileFingerprint(
  data: CreateReconciliationReportDTOType,
): string {
  const entries = [...data.entries]
    .map((entry) => ({
      reference: entry.reference,
      // Normalised so 100 and 100.00 are the same file.
      amount: toPiasters(entry.amount).toString(),
      status: entry.status,
    }))
    .sort((a, b) =>
      `${a.reference}|${a.amount}|${a.status}`.localeCompare(
        `${b.reference}|${b.amount}|${b.status}`,
      ),
    );
  return createHash('sha256')
    .update(
      stableStringify({
        billerCode: data.billerCode.trim().toLowerCase(),
        settlementDate: data.settlementDate,
        fileComplete: data.fileComplete,
        entries,
      }),
    )
    .digest('hex');
}

// Absence from a settlement file resolves Unknown as failed only
// when the file is attested complete, non-empty, and for a day that
// has already ended in Africa/Cairo. Today's file is still growing,
// so absence from it proves nothing (brief 2.5).
export function canResolveMissingUnknown(
  data: CreateReconciliationReportDTOType,
  now: Date = new Date(),
): boolean {
  return (
    data.fileComplete &&
    data.entries.length > 0 &&
    data.settlementDate < cairoToday(now)
  );
}

export class ReconciliationService {
  private readonly relayMaxAttempts: number;
  private readonly relayUnprocessedGraceSeconds: number;
  private readonly relayLeaseSeconds: number;

  constructor(
    private readonly repository: ReconciliationRepository,
    private readonly database: Pick<Database, 'transaction'>,
    private readonly audit?: AuditWriter,
    private readonly publishSettlementEvent: (
      payload: SettlementFileReceivedPayload,
    ) => Promise<void> = publishSettlementFileReceived,
    private readonly options: ReconciliationServiceOptions = {},
  ) {
    this.relayMaxAttempts = Math.max(1, options.relayMaxAttempts ?? 10);
    this.relayUnprocessedGraceSeconds = Math.max(
      0,
      options.relayUnprocessedGraceSeconds ?? 300,
    );
    this.relayLeaseSeconds = Math.max(1, options.relayLeaseSeconds ?? 120);
  }

  // Producer (FR-26 architecture evolution): a support/admin upload is
  // recorded and audit-logged durably first, then published durably to
  // Redis Streams after commit. The Idempotency-Key is the event ID,
  // so a retry republishes the same event and the consumer/report
  // deduplicates it. published_at is set only after XADD succeeds;
  // on failure the intake stays for the outbox relay.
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
    await this.assertKnownBiller(data.billerCode);
    const intake = await this.recordIntake(uploadedBy, data, eventId);
    const canonicalEventId = intake.eventId;
    if (!intake.inserted) {
      const existingReport =
        await this.repository.findReportBySourceEvent(canonicalEventId);
      if (existingReport) {
        await this.notifyPendingResolutions(canonicalEventId);
        return {
          eventId: canonicalEventId,
          status: 'accepted',
          duplicate: true,
        };
      }
      // Manual retry also revives an intake the relay marked dead.
      await this.repository.resetDeadSettlementEvent(canonicalEventId);
    }
    try {
      await this.publishSettlementEvent({
        eventId: canonicalEventId,
        uploadedBy: intake.uploadedBy,
        settlement: intake.settlement,
      });
    } catch (err) {
      logger.error('Failed to publish settlement file event', {
        eventId: canonicalEventId,
        error: err instanceof Error ? err.message : String(err),
      });
      await this.repository
        .recordSettlementPublishFailure(
          canonicalEventId,
          60,
          true,
          this.relayMaxAttempts,
          err instanceof Error ? err.message : String(err),
        )
        .catch((recordErr: unknown) => {
          logger.error('Failed to record settlement publish failure', {
            eventId: canonicalEventId,
            error:
              recordErr instanceof Error
                ? recordErr.message
                : String(recordErr),
          });
        });
      throw new AppError(
        'Settlement file was recorded but could not be queued; retry with the same Idempotency-Key',
        503,
      );
    }
    try {
      await this.repository.markSettlementEventPublished(
        canonicalEventId,
        this.relayUnprocessedGraceSeconds,
      );
    } catch (err) {
      // XADD succeeded but the marker did not: the relay will
      // republish and the consumer deduplicates, so do not fail.
      logger.error('Failed to mark settlement event as published', {
        eventId: canonicalEventId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return {
      eventId: canonicalEventId,
      status: 'accepted',
      duplicate: !intake.inserted,
    };
  }

  // Synchronous manual run with the same intake, audit, dedupe and
  // Unknown-resolution rules as the event flow. The required UUID
  // Idempotency-Key is the source event ID, so repeating the request
  // returns the original report instead of creating a second one.
  async createReportDirect(
    authUser: AuthenticatedUser,
    data: CreateReconciliationReportDTOType,
    eventId: string,
  ): Promise<{ report: ReconciliationReportDTO; duplicate: boolean }> {
    this.assertStaff(authUser);
    const uploadedBy = {
      id: authUser.id,
      role: authUser.role as 'support' | 'admin',
    };
    await this.assertKnownBiller(data.billerCode);
    const intake = await this.recordIntake(uploadedBy, data, eventId);
    const canonicalEventId = intake.eventId;
    if (!intake.inserted) {
      const existing =
        await this.repository.findReportBySourceEvent(canonicalEventId);
      if (existing) {
        await this.notifyPendingResolutions(canonicalEventId);
        return {
          report: this.toDTO(
            existing.report,
            existing.items.map((item) => this.itemToDifference(item)),
          ),
          duplicate: true,
        };
      }
    }
    const report = await this.createReport(
      intake.uploadedBy,
      intake.settlement,
      canonicalEventId,
    );
    if (!report) {
      const existing =
        await this.repository.findReportBySourceEvent(canonicalEventId);
      if (existing) {
        await this.notifyPendingResolutions(canonicalEventId);
        return {
          report: this.toDTO(
            existing.report,
            existing.items.map((item) => this.itemToDifference(item)),
          ),
          duplicate: true,
        };
      }
      throw new AppError(
        'Settlement file was already processed without a linked report',
        409,
      );
    }
    return { report, duplicate: !intake.inserted };
  }

  // Consumer entry point. An event is trusted only when the durable
  // intake record exists and matches the uploader and payload exactly;
  // a forged Redis entry therefore cannot create a report, move money
  // or write an audit row under an invented support/admin identity.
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

  // FR-26 + brief 2.5: compare one biller's settlement file, resolve
  // Unknown payments from its evidence, and store the report. The
  // processed marker, money movement, state changes, report and audit
  // rows share one transaction; notifications go out after commit.
  async createReport(
    authUser: AuthenticatedUser,
    data: CreateReconciliationReportDTOType,
    eventId: string,
  ): Promise<ReconciliationReportDTO | null> {
    this.assertStaff(authUser);
    const actor = {
      id: authUser.id,
      role: authUser.role as 'support' | 'admin',
    };
    const resolveMissingUnknown = canResolveMissingUnknown(data);

    const outcome = await this.database.transaction(async (client) => {
      // One repeatable-read snapshot for the comparison, the Unknown
      // resolutions and the report, so a payment changing state
      // concurrently cannot produce a stale difference. A
      // serialization conflict rolls the whole report back and the
      // event is redelivered; no partial money movement survives.
      await client.query(
        'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ',
      );
      if (!(await this.repository.markEventProcessed(client, eventId))) {
        return null;
      }
      const payments = await this.repository.listPaymentsForReport(
        {
          references: data.entries.map((entry) => entry.reference),
          settlementDate: data.settlementDate,
          billerCode: data.billerCode,
        },
        client,
      );
      const result = compareSettlement(
        data.billerCode,
        data.entries,
        payments,
        { resolveMissingUnknown },
      );
      if (result.resolutions.length > 0 && !this.options.resolver) {
        throw new Error(
          'Unknown payment resolver is not wired for reconciliation',
        );
      }
      const differences = [...result.differences];
      let matchedCount = result.matchedCount;
      let resolvedCount = 0;
      const settledPayments: Array<{
        payment: Payment;
        outcome: 'completed' | 'failed';
      }> = [];

      // Deterministic order: two files resolving overlapping Unknown
      // payments lock wallets/payments in the same sequence.
      const candidates = [...result.resolutions].sort((a, b) =>
        a.reference.localeCompare(b.reference),
      );
      for (const candidate of candidates) {
        const resolution =
          await this.options.resolver!.resolveUnknownInTransaction(
            client,
            actor,
            candidate.reference,
            candidate.outcome,
            {
              billerCode: data.billerCode,
              amount: candidate.settlementAmount,
              reason:
                candidate.reason === 'settlement_paid'
                  ? `Reconciliation: settlement file for ${data.billerCode} on ${data.settlementDate} confirms payment`
                  : candidate.reason === 'settlement_failed'
                    ? `Reconciliation: settlement file for ${data.billerCode} on ${data.settlementDate} reports payment failed`
                    : `Reconciliation: payment absent from ${data.billerCode} settlement file on ${data.settlementDate}`,
            },
          );
        if (resolution.settledNow) {
          resolvedCount += 1;
          settledPayments.push({
            payment: resolution.payment,
            outcome: candidate.outcome,
          });
          continue;
        }
        if (resolution.alreadyFinal && resolution.outcomeMatches) {
          matchedCount += 1;
          if (candidate.reason === 'missing_from_settlement') {
            const index = differences.findIndex(
              (difference) =>
                difference.reference === candidate.reference &&
                difference.differenceType === 'missing_from_settlement',
            );
            if (index >= 0) differences.splice(index, 1);
          }
          continue;
        }
        const alreadyFlagged = differences.some(
          (difference) => difference.reference === candidate.reference,
        );
        if (!alreadyFlagged) {
          differences.push({
            reference: candidate.reference,
            differenceType:
              resolution.blockedReason === 'biller_mismatch'
                ? 'biller_mismatch'
                : resolution.blockedReason === 'amount_mismatch'
                  ? 'amount_mismatch'
                  : 'status_mismatch',
            settlementAmount: candidate.settlementAmount ?? null,
            settlementStatus:
              candidate.reason === 'missing_from_settlement'
                ? null
                : candidate.outcome === 'completed'
                  ? 'paid'
                  : 'failed',
            paylinkAmount: resolution.payment.amount,
            paylinkStatus: resolution.payment.status,
            detail:
              'Unknown payment could not be resolved from settlement ' +
              `evidence (${resolution.blockedReason ?? 'already final'}); ` +
              'support must review before any money moves',
          });
        }
      }

      const created = await this.repository.createReport(client, {
        billerCode: data.billerCode,
        settlementDate: data.settlementDate,
        createdBy: authUser.id,
        settlementCount: result.settlementCount,
        matchedCount,
        resolvedCount,
        sourceEventId: eventId,
        differences,
      });
      await this.repository.recordResolutions(client, {
        eventId,
        reportId: created.id,
        resolutions: settledPayments.map(({ payment, outcome }) => ({
          reference: payment.reference,
          outcome,
        })),
      });
      await this.audit?.record(client, {
        actorId: authUser.id,
        actorRole: authUser.role,
        action: AuditAction.ReconciliationReportCreated,
        entityType: 'reconciliation_report',
        entityReference: created.id,
        amount: null,
        reason:
          `Settlement ${data.settlementDate} for ${data.billerCode}: ` +
          `${matchedCount} matched, ${resolvedCount} Unknown resolved, ` +
          `${differences.length} differences`,
        metadata: {
          eventId,
          billerCode: data.billerCode,
          settlementDate: data.settlementDate,
          settlementCount: result.settlementCount,
          matchedCount,
          resolvedCount,
          differenceCount: differences.length,
        },
      });
      return { report: created, differences, settledPayments };
    });

    if (!outcome) {
      await this.notifyPendingResolutions(eventId);
      const existing =
        await this.repository.findReportBySourceEvent(eventId);
      return existing
        ? this.toDTO(
            existing.report,
            existing.items.map((item) => this.itemToDifference(item)),
          )
        : null;
    }

    // ADR-004: result is saved before notifications are published.
    // notified_at is set only after the durable publish succeeds;
    // a failure leaves the resolution unnotified for the recovery
    // sweep instead of being marked sent and lost. Notification
    // dedupe makes a redelivered event safe.
    for (const { payment } of outcome.settledPayments) {
      const notified = await this.notifyResolution(eventId, () =>
        this.options.resolver!.notifyReconciliationSettled(payment),
      );
      if (notified) {
        await this.markNotified(eventId, payment.reference);
      }
    }
    return this.toDTO(outcome.report, outcome.differences);
  }

  // Outbox relay: republish intake rows that never reached Redis, or
  // reached Redis but produced no report within the grace period
  // (consumer down, entry DLQed, group recreated). Republishing is
  // idempotent because the consumer verifies the intake row and the
  // processed marker/report source event deduplicate it.
  async publishPendingSettlementEvents(
    limit = 20,
  ): Promise<{ claimed: number; published: number; failed: number }> {
    const exhausted = await this.repository.markExhaustedSettlementEventsDead(
      this.relayMaxAttempts,
    );
    if (exhausted > 0) {
      logger.error('Settlement outbox intakes marked dead', {
        count: exhausted,
        maxAttempts: this.relayMaxAttempts,
      });
    }
    const claimed = await this.database.transaction((client) =>
      this.repository.claimSettlementEventsForPublish(client, {
        limit,
        maxAttempts: this.relayMaxAttempts,
        unprocessedGraceSeconds: this.relayUnprocessedGraceSeconds,
        leaseSeconds: this.relayLeaseSeconds,
      }),
    );
    let published = 0;
    let failed = 0;
    for (const event of claimed) {
      const settlement = CreateReconciliationReportDTO.safeParse(
        event.settlement,
      );
      try {
        if (!settlement.success) {
          throw new Error('Recorded settlement file is invalid');
        }
        await this.publishSettlementEvent({
          eventId: event.event_id,
          uploadedBy: {
            id: event.uploaded_by,
            role: event.uploaded_by_role,
          },
          settlement: settlement.data,
        });
        await this.repository.markSettlementEventPublished(
          event.event_id,
          this.relayUnprocessedGraceSeconds,
        );
        published += 1;
      } catch (err) {
        failed += 1;
        const delaySeconds = Math.min(
          3600,
          60 * 2 ** Math.min(event.publish_attempts, 6),
        );
        logger.error('Settlement outbox relay publish failed', {
          eventId: event.event_id,
          publishAttempts: event.publish_attempts,
          error: err instanceof Error ? err.message : String(err),
        });
        await this.repository
          .recordSettlementPublishFailure(
            event.event_id,
            delaySeconds,
            false,
            this.relayMaxAttempts,
            err instanceof Error ? err.message : String(err),
          )
          .catch((recordErr: unknown) => {
            logger.error('Failed to record settlement relay failure', {
              eventId: event.event_id,
              error:
                recordErr instanceof Error
                  ? recordErr.message
                  : String(recordErr),
            });
          });
      }
    }
    return { claimed: claimed.length, published, failed };
  }

  // Recovery sweep for resolution notifications whose durable
  // publish failed (Redis down, dispatch failure) or whose process
  // died after the report commit. Runs on the relay interval, so
  // recovery does not depend on a duplicate upload. notified_at is
  // set only after a successful durable publish.
  async recoverPendingResolutionNotifications(
    limit = 50,
  ): Promise<{ pending: number; notified: number; failed: number }> {
    if (!this.options.resolver) {
      return { pending: 0, notified: 0, failed: 0 };
    }
    const pending =
      await this.repository.listAllUnnotifiedResolutions(limit);
    let notified = 0;
    let failed = 0;
    for (const resolution of pending) {
      const ok = await this.notifyResolution(resolution.event_id, () =>
        this.options.resolver!.notifyReconciliationSettledByReference(
          resolution.reference,
        ),
      );
      if (ok) {
        await this.markNotified(resolution.event_id, resolution.reference);
        notified += 1;
      } else {
        failed += 1;
      }
    }
    return { pending: pending.length, notified, failed };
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

  private async assertKnownBiller(billerCode: string): Promise<void> {
    if (
      this.options.billerExists &&
      !(await this.options.billerExists(billerCode))
    ) {
      throw new AppError(`Unknown billerCode: ${billerCode}`, 422);
    }
  }

  // ADR-004 recovery: resolutions are saved in the report transaction
  // before notification. If the process died after commit, a duplicate
  // event/request finds the unnotified rows and publishes them;
  // notification dedupe prevents a second customer message.
  private async notifyPendingResolutions(eventId: string): Promise<void> {
    if (!this.options.resolver) return;
    const pending =
      await this.repository.listUnnotifiedResolutions(eventId);
    for (const resolution of pending) {
      const notified = await this.notifyResolution(eventId, () =>
        this.options.resolver!.notifyReconciliationSettledByReference(
          resolution.reference,
        ),
      );
      if (notified) {
        await this.markNotified(eventId, resolution.reference);
      }
    }
  }

  // Returns true only when the durable notification publish
  // succeeded. A failure is logged and leaves the resolution
  // unnotified for the recovery sweep; it never marks it sent.
  private async notifyResolution(
    eventId: string,
    publish: () => Promise<void>,
  ): Promise<boolean> {
    try {
      await publish();
      return true;
    } catch (err) {
      logger.error('Reconciliation resolution notification failed', {
        eventId,
        error: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  }

  private async markNotified(
    eventId: string,
    reference: string,
  ): Promise<void> {
    await this.repository
      .markResolutionNotified(eventId, reference)
      .catch((err: unknown) => {
        // The publish succeeded; if the marker fails the recovery
        // sweep republishes and notification dedupe prevents a
        // second customer message.
        logger.error('Failed to mark reconciliation notification sent', {
          eventId,
          reference,
          error: err instanceof Error ? err.message : String(err),
        });
      });
  }

  // Records the intake, or resolves it to the existing intake when
  // the event ID or the file fingerprint was already recorded. The
  // canonical uploader/settlement are returned so a duplicate file
  // under a new key republishes/processes the original event, never
  // a second report. Reusing an event ID with a different file is a
  // 409; the same file from another staff member is a duplicate.
  private async recordIntake(
    uploadedBy: { id: string; role: 'support' | 'admin' },
    data: CreateReconciliationReportDTOType,
    eventId: string,
  ): Promise<{
    inserted: boolean;
    eventId: string;
    uploadedBy: { id: string; role: 'support' | 'admin' };
    settlement: CreateReconciliationReportDTOType;
  }> {
    const fileFingerprint = settlementFileFingerprint(data);
    const inserted = await this.database.transaction(async (client) => {
      const wasInserted = await this.repository.recordSettlementEvent(
        client,
        {
          eventId,
          uploadedBy: uploadedBy.id,
          uploadedByRole: uploadedBy.role,
          settlement: data,
          fileFingerprint,
        },
      );
      if (wasInserted) {
        // FR-25: accepting a settlement file is a staff action, even
        // if Redis/consumer processing fails afterwards.
        await this.audit?.record(client, {
          actorId: uploadedBy.id,
          actorRole: uploadedBy.role,
          action: AuditAction.SettlementFileReceived,
          entityType: 'reconciliation_settlement_file',
          entityReference: eventId,
          amount: null,
          reason:
            `Settlement file received for ${data.billerCode} ` +
            `on ${data.settlementDate}`,
          metadata: {
            eventId,
            billerCode: data.billerCode,
            settlementDate: data.settlementDate,
            settlementCount: data.entries.length,
            fileComplete: data.fileComplete,
          },
        });
      }
      return wasInserted;
    });
    if (inserted) {
      return { inserted, eventId, uploadedBy, settlement: data };
    }
    const byEventId = await this.repository.findSettlementEvent(eventId);
    if (byEventId) {
      const recorded = this.parseRecordedSettlement(byEventId.settlement);
      if (
        byEventId.uploaded_by !== uploadedBy.id ||
        byEventId.uploaded_by_role !== uploadedBy.role ||
        !recorded ||
        stableStringify(recorded) !== stableStringify(data)
      ) {
        throw new AppError(
          'Idempotency-Key was already used with a different settlement file',
          409,
        );
      }
      return { inserted, eventId, uploadedBy, settlement: data };
    }
    const byFingerprint =
      await this.repository.findSettlementEventByFingerprint(
        fileFingerprint,
      );
    const recorded = byFingerprint
      ? this.parseRecordedSettlement(byFingerprint.settlement)
      : null;
    if (!byFingerprint || !recorded) {
      throw new AppError(
        'Settlement file intake conflict could not be resolved; retry',
        409,
      );
    }
    return {
      inserted,
      eventId: byFingerprint.event_id,
      uploadedBy: {
        id: byFingerprint.uploaded_by,
        role: byFingerprint.uploaded_by_role,
      },
      settlement: recorded,
    };
  }

  private parseRecordedSettlement(
    settlement: unknown,
  ): CreateReconciliationReportDTOType | null {
    const parsed = CreateReconciliationReportDTO.safeParse(settlement);
    return parsed.success ? parsed.data : null;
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
      resolvedCount: report.resolved_count ?? 0,
      differenceCount: report.difference_count,
      differences,
      createdAt: report.created_at,
    };
  }
}
