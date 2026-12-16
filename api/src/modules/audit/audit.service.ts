import type { DbExecutor } from '../../lib/db';
import { AppError } from '../../lib/error/error';
import {
  AuditEntryInput,
  AuditLogDTO,
} from './audit.model';
import { AuditRepository } from './audit.repo';

// The port other modules depend on. Payments and Wallet receive an
// AuditWriter so their unit tests can inject a fake, while the
// routes wire the real repository-backed writer.
export interface AuditWriter {
  record(executor: DbExecutor, entry: AuditEntryInput): Promise<void>;
}

export class AuditService implements AuditWriter {
  constructor(private readonly auditRepository: AuditRepository) {}

  async record(
    executor: DbExecutor,
    entry: AuditEntryInput,
  ): Promise<void> {
    if (!entry.entityReference.trim()) {
      throw new AppError('Audit entry needs an entity reference', 500, false);
    }
    if (
      entry.amount !== null &&
      !/^-?(0|[1-9]\d{0,16})(\.\d{1,2})?$/.test(entry.amount)
    ) {
      throw new AppError('Audit amount must be a valid decimal', 500, false);
    }
    await this.auditRepository.insert(executor, entry);
  }

  // Support/admin read side (FR-20/FR-25): trace one payment or one
  // action type through the log.
  async list(filters: {
    entityReference?: string;
    action?: string;
    limit: number;
    offset: number;
  }): Promise<AuditLogDTO[]> {
    const rows = await this.auditRepository.list(filters);
    return rows.map((row) => ({
      id: row.id,
      actorId: row.actor_id,
      actorRole: row.actor_role,
      action: row.action,
      entityType: row.entity_type,
      entityReference: row.entity_reference,
      amount: row.amount,
      reason: row.reason,
      metadata: row.metadata,
      createdAt: row.created_at,
    }));
  }
}
