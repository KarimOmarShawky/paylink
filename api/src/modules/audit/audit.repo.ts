import { Pool } from 'pg';
import type { DbExecutor } from '../../lib/db';
import { AuditEntryInput, AuditLogRow } from './audit.model';

export class AuditRepository {
  constructor(private readonly db: Pool) {}

  // Insert through the caller's executor: money movements pass their
  // transaction client, so the audit row commits or rolls back
  // together with the ledger entries it describes. There is no
  // update or delete method: the log is append-only.
  async insert(
    executor: DbExecutor,
    entry: AuditEntryInput,
  ): Promise<void> {
    await executor.query(
      `
        INSERT INTO audit_log (
          actor_id, actor_role, action, entity_type,
          entity_reference, amount, reason, metadata
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
      `,
      [
        entry.actorId,
        entry.actorRole,
        entry.action,
        entry.entityType,
        entry.entityReference,
        entry.amount,
        entry.reason,
        JSON.stringify(entry.metadata ?? {}),
      ],
    );
  }

  async list(filters: {
    entityReference?: string;
    action?: string;
    limit: number;
    offset: number;
  }): Promise<AuditLogRow[]> {
    const result = await this.db.query<AuditLogRow>(
      `
        SELECT
          id, actor_id, actor_role, action, entity_type,
          entity_reference, amount::text AS amount, reason,
          metadata, created_at
        FROM audit_log
        WHERE ($1::text IS NULL OR entity_reference = $1)
          AND ($2::text IS NULL OR action = $2)
        ORDER BY created_at DESC
        LIMIT $3 OFFSET $4
      `,
      [
        filters.entityReference ?? null,
        filters.action ?? null,
        filters.limit,
        filters.offset,
      ],
    );
    return result.rows;
  }
}
