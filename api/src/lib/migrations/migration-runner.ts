import { createHash } from 'crypto';
import { readdir, readFile } from 'fs/promises';
import path from 'path';
import { Pool, PoolClient } from 'pg';

export interface MigrationFile {
  name: string;
  sql: string;
}

export interface MigrationRunResult {
  applied: string[];
  baselined: string[];
  alreadyApplied: string[];
  seeded: boolean;
}

export interface MigrationLogger {
  info(message: string): void;
  warn(message: string): void;
}

export interface MigrationRunnerOptions {
  directory?: string;
  migrations?: MigrationFile[];
  seedSql?: string | null;
  lockTimeoutMs?: number;
  lockRetryMs?: number;
  connectAttempts?: number;
  connectRetryMs?: number;
  logger?: MigrationLogger;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

interface AppliedMigration {
  name: string;
  checksum: string;
}

interface SchemaObjects {
  tables: Set<string>;
  columns: Set<string>;
  indexes: Set<string>;
  constraints: Set<string>;
}

const MIGRATION_PATTERN = /^(\d+)_.+\.sql$/;
const LOCK_NAME = 'paylink_schema_migrations';
const DEFAULT_LOCK_TIMEOUT_MS = 60_000;
const DEFAULT_LOCK_RETRY_MS = 250;
const DEFAULT_CONNECT_ATTEMPTS = 20;
const DEFAULT_CONNECT_RETRY_MS = 500;

const defaultLogger: MigrationLogger = {
  info: (message) => console.log(message),
  warn: (message) => console.warn(message),
};

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

export function migrationChecksum(sql: string): string {
  return createHash('sha256')
    .update(sql.replace(/\r\n/g, '\n'))
    .digest('hex');
}


/**
 * Remove a migration file's own outer transaction markers.
 *
 * Migration 012 (already merged on main) wraps its statements in
 * BEGIN; ... COMMIT; so it was safe to run by hand. The runner now
 * executes every pending migration inside its own transaction and
 * records it in schema_migrations in that same transaction, so the
 * file's markers must not reach PostgreSQL: a nested BEGIN only
 * warns, and the file's COMMIT would close the runner's transaction
 * before the schema_migrations row is written. Only standalone
 * BEGIN;/COMMIT; lines are removed; the checksum is still computed
 * from the original file contents, so editing nothing in 012 keeps
 * existing checksums and baselines valid.
 */
export function stripOuterTransactionMarkers(sql: string): string {
  return sql.replace(/^\s*(?:BEGIN|COMMIT)\s*;\s*$/gim, '');
}

export function sortMigrationFiles(
  files: MigrationFile[],
): MigrationFile[] {
  const seenPrefixes = new Map<number, string>();
  const decorated = files.map((file) => {
    const match = MIGRATION_PATTERN.exec(file.name);
    if (!match) {
      throw new Error(
        `Invalid migration filename "${file.name}"; expected <number>_<name>.sql`,
      );
    }
    const prefix = Number(match[1]);
    const existing = seenPrefixes.get(prefix);
    if (existing) {
      throw new Error(
        `Duplicate migration number ${match[1]}: ${existing} and ${file.name}`,
      );
    }
    seenPrefixes.set(prefix, file.name);
    return { file, prefix };
  });

  return decorated
    .sort(
      (a, b) =>
        a.prefix - b.prefix || a.file.name.localeCompare(b.file.name),
    )
    .map(({ file }) => file);
}

export async function discoverMigrationFiles(
  directory: string = __dirname,
): Promise<{ migrations: MigrationFile[]; seedSql: string | null }> {
  const entries = await readdir(directory, { withFileTypes: true });
  const names = entries
    .filter((entry) => entry.isFile() && MIGRATION_PATTERN.test(entry.name))
    .map((entry) => entry.name);

  const migrations = await Promise.all(
    names.map(async (name) => ({
      name,
      sql: await readFile(path.join(directory, name), 'utf8'),
    })),
  );

  let seedSql: string | null = null;
  if (entries.some((entry) => entry.isFile() && entry.name === 'seed.sql')) {
    seedSql = await readFile(path.join(directory, 'seed.sql'), 'utf8');
  }

  return { migrations: sortMigrationFiles(migrations), seedSql };
}

// Signatures for migrations that existed before automatic tracking
// (001-012 on current main). They let an already-migrated database be
// baselined without re-running CREATE TABLE statements, while a
// partially-created schema stops with a clear error instead of being
// guessed at or overwritten. Future migrations after 012 need no entry
// here: discovery finds the file and the tracking table decides
// whether it has run. Baselining 011/012 also avoids re-running 012,
// whose file contains its own BEGIN/COMMIT, inside the runner's
// transaction on a manually migrated database.
const BASELINE_SIGNATURES: Record<
  string,
  { tables?: string[]; columns?: string[]; indexes?: string[]; constraints?: string[] }
> = {
  '001_user.sql': {
    tables: ['users'],
    columns: [
      'users.id',
      'users.national_id',
      'users.full_name',
      'users.phone_number',
      'users.email',
      'users.password_hash',
      'users.role',
      'users.verification_level',
      'users.status',
      'users.blocked_until',
      'users.block_reason',
    ],
  },
  '002_wallet.sql': {
    tables: ['wallets'],
    columns: ['wallets.id', 'wallets.user_id'],
  },
  '003_ledger.sql': {
    tables: ['ledger_entries'],
    columns: [
      'ledger_entries.wallet_id',
      'ledger_entries.type',
      'ledger_entries.bucket',
      'ledger_entries.amount',
      'ledger_entries.reference',
    ],
    indexes: [
      'idx_ledger_entries_wallet_created_at',
      'idx_ledger_entries_wallet_bucket',
    ],
  },
  '004_biller_catalog.sql': {
    tables: ['billers', 'services', 'input_fields', 'biller_callbacks'],
    indexes: [
      'idx_services_biller_id',
      'idx_input_fields_service_id',
      'idx_biller_callbacks_transaction',
    ],
  },
  '005_payment.sql': {
    tables: ['payments', 'payment_state_changes'],
    columns: [
      'payments.reference',
      'payments.user_id',
      'payments.wallet_id',
      'payments.biller_code',
      'payments.service_code',
      'payments.amount',
      'payments.fee_amount',
      'payments.total_amount',
      'payments.status',
      'payments.idempotency_key',
      'payments.unknown_since',
      'payments.requery_attempts',
      'payments.next_requery_at',
    ],
    indexes: [
      'idx_payments_user_created_at',
      'idx_payments_status',
      'idx_payment_state_changes_payment_created_at',
      'idx_payments_unknown_requery_due',
      'idx_payments_stuck_recovery',
    ],
    constraints: ['payments_idempotency_key_length'],
  },
  '006_fee.sql': {
    tables: ['fee_rules', 'fee_promotions'],
    indexes: [
      'uq_fee_rules_active_service_default',
      'uq_fee_rules_active_service_biller',
      'idx_fee_promotions_biller_window',
    ],
  },
  '007_notification.sql': {
    tables: ['notifications'],
    indexes: [
      'idx_notifications_user_created_at',
      'idx_notifications_payment_id',
      'idx_notifications_status_retry',
    ],
  },
  '008_refund_requests.sql': {
    tables: ['refund_requests'],
    indexes: ['refund_requests_one_active_per_payment'],
  },
  '009_agent_commission.sql': {
    columns: ['payments.agent_id', 'payments.commission_amount'],
    indexes: ['idx_payments_agent_created_at'],
    constraints: [
      'payments_commission_within_fee',
      'payments_commission_needs_agent',
    ],
  },
  '010_audit_reconciliation.sql': {
    tables: ['audit_log', 'reconciliation_reports', 'reconciliation_items'],
    indexes: [
      'idx_audit_log_entity',
      'idx_audit_log_actor',
      'idx_audit_log_action',
      'idx_reconciliation_items_report',
    ],
  },
  '011_notification_dedupe_index.sql': {
    indexes: ['uq_notifications_payment_event_channel'],
  },
  '012_reconciliation_processed_events.sql': {
    tables: [
      'reconciliation_settlement_events',
      'reconciliation_processed_events',
      'reconciliation_resolutions',
    ],
    columns: [
      'reconciliation_settlement_events.event_id',
      'reconciliation_settlement_events.uploaded_by',
      'reconciliation_settlement_events.uploaded_by_role',
      'reconciliation_settlement_events.settlement',
      'reconciliation_settlement_events.file_fingerprint',
      'reconciliation_settlement_events.received_at',
      'reconciliation_settlement_events.published_at',
      'reconciliation_settlement_events.publish_attempts',
      'reconciliation_settlement_events.next_publish_attempt_at',
      'reconciliation_settlement_events.publish_dead_at',
      'reconciliation_settlement_events.last_publish_error',
      'reconciliation_processed_events.event_id',
      'reconciliation_processed_events.processed_at',
      'reconciliation_reports.resolved_count',
      'reconciliation_reports.source_event_id',
      'reconciliation_resolutions.event_id',
      'reconciliation_resolutions.report_id',
      'reconciliation_resolutions.reference',
      'reconciliation_resolutions.outcome',
      'reconciliation_resolutions.notified_at',
      'reconciliation_resolutions.created_at',
    ],
    indexes: [
      'uq_reconciliation_reports_source_event',
      'uq_reconciliation_settlement_file_fingerprint',
      'idx_reconciliation_resolutions_unnotified',
      'idx_reconciliation_settlement_events_relay',
    ],
    constraints: [
      'reconciliation_settlement_events_role_check',
      'reconciliation_settlement_events_attempts_check',
      'reconciliation_reports_resolved_count_check',
      'reconciliation_resolutions_outcome_check',
      'reconciliation_reports_source_event_fk',
      'reconciliation_items_difference_type_check',
    ],
  },
};

async function connectWithRetry(
  pool: Pool,
  options: Required<
    Pick<
      MigrationRunnerOptions,
      'connectAttempts' | 'connectRetryMs' | 'sleep' | 'logger'
    >
  >,
): Promise<PoolClient> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= options.connectAttempts; attempt += 1) {
    try {
      return await pool.connect();
    } catch (err) {
      lastError = err;
      if (attempt === options.connectAttempts) {
        break;
      }
      options.logger.warn(
        `Database is not ready for migrations (attempt ${attempt}/${options.connectAttempts}); retrying.`,
      );
      await options.sleep(options.connectRetryMs);
    }
  }
  throw new Error(
    `Could not connect to the database to run migrations: ${
      lastError instanceof Error ? lastError.message : String(lastError)
    }`,
    { cause: lastError },
  );
}

async function acquireLock(
  client: PoolClient,
  options: Required<
    Pick<
      MigrationRunnerOptions,
      'lockTimeoutMs' | 'lockRetryMs' | 'sleep' | 'now'
    >
  >,
): Promise<void> {
  const deadline = options.now() + options.lockTimeoutMs;
  for (;;) {
    const result = await client.query<{ locked: boolean }>(
      'SELECT pg_try_advisory_lock(hashtext($1)) AS locked',
      [LOCK_NAME],
    );
    if (result.rows[0]?.locked) {
      return;
    }
    if (options.now() >= deadline) {
      throw new Error(
        `Timed out waiting ${options.lockTimeoutMs}ms for the migration lock; another instance may be migrating.`,
      );
    }
    await options.sleep(options.lockRetryMs);
  }
}

async function readSchemaObjects(
  client: PoolClient,
): Promise<SchemaObjects> {
  const [tables, columns, indexes, constraints] = await Promise.all([
    client.query<{ name: string }>(
      `SELECT table_name AS name
       FROM information_schema.tables
       WHERE table_schema = 'public'`,
    ),
    client.query<{ name: string }>(
      `SELECT table_name || '.' || column_name AS name
       FROM information_schema.columns
       WHERE table_schema = 'public'`,
    ),
    client.query<{ name: string }>(
      `SELECT indexname AS name
       FROM pg_indexes
       WHERE schemaname = 'public'`,
    ),
    client.query<{ name: string }>(
      `SELECT conname AS name
       FROM pg_constraint
       WHERE connamespace = 'public'::regnamespace`,
    ),
  ]);

  return {
    tables: new Set(tables.rows.map((row) => row.name)),
    columns: new Set(columns.rows.map((row) => row.name)),
    indexes: new Set(indexes.rows.map((row) => row.name)),
    constraints: new Set(constraints.rows.map((row) => row.name)),
  };
}

function signatureState(
  name: string,
  objects: SchemaObjects,
): { complete: boolean; present: string[]; missing: string[] } | null {
  const signature = BASELINE_SIGNATURES[name];
  if (!signature) {
    return null;
  }

  const groups: Array<[string, string[] | undefined, Set<string>]> = [
    ['table', signature.tables, objects.tables],
    ['column', signature.columns, objects.columns],
    ['index', signature.indexes, objects.indexes],
    ['constraint', signature.constraints, objects.constraints],
  ];
  const present: string[] = [];
  const missing: string[] = [];
  for (const [kind, expected, actual] of groups) {
    for (const item of expected ?? []) {
      (actual.has(item) ? present : missing).push(`${kind} ${item}`);
    }
  }
  return { complete: missing.length === 0, present, missing };
}

async function recordMigration(
  client: PoolClient,
  migration: MigrationFile,
  baseline: boolean,
): Promise<void> {
  await client.query(
    `INSERT INTO schema_migrations (name, checksum, baseline)
     VALUES ($1, $2, $3)`,
    [migration.name, migrationChecksum(migration.sql), baseline],
  );
}

export async function runMigrations(
  pool: Pool,
  options: MigrationRunnerOptions = {},
): Promise<MigrationRunResult> {
  const logger = options.logger ?? defaultLogger;
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;
  const discovered =
    options.migrations === undefined
      ? await discoverMigrationFiles(options.directory)
      : {
          migrations: sortMigrationFiles(options.migrations),
          seedSql: options.seedSql ?? null,
        };
  const migrations = discovered.migrations;
  const seedSql =
    options.seedSql === undefined ? discovered.seedSql : options.seedSql;

  const client = await connectWithRetry(pool, {
    connectAttempts: options.connectAttempts ?? DEFAULT_CONNECT_ATTEMPTS,
    connectRetryMs: options.connectRetryMs ?? DEFAULT_CONNECT_RETRY_MS,
    sleep,
    logger,
  });

  let locked = false;
  try {
    await acquireLock(client, {
      lockTimeoutMs: options.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS,
      lockRetryMs: options.lockRetryMs ?? DEFAULT_LOCK_RETRY_MS,
      sleep,
      now,
    });
    locked = true;

    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name TEXT PRIMARY KEY,
        checksum TEXT NOT NULL,
        baseline BOOLEAN NOT NULL DEFAULT FALSE,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);

    const appliedResult = await client.query<AppliedMigration>(
      'SELECT name, checksum FROM schema_migrations ORDER BY name ASC',
    );
    const applied = new Map(
      appliedResult.rows.map((row) => [row.name, row.checksum]),
    );
    const knownNames = new Set(migrations.map((migration) => migration.name));
    for (const name of applied.keys()) {
      if (!knownNames.has(name)) {
        logger.warn(
          `Migration ${name} is recorded in the database but is not present in this code version; leaving the schema unchanged.`,
        );
      }
    }

    for (const migration of migrations) {
      const recordedChecksum = applied.get(migration.name);
      if (
        recordedChecksum !== undefined &&
        recordedChecksum !== migrationChecksum(migration.sql)
      ) {
        throw new Error(
          `Migration ${migration.name} changed after it was applied. ` +
            'Restore the applied file or add a new migration instead of editing it.',
        );
      }
    }

    const objects = await readSchemaObjects(client);
    const result: MigrationRunResult = {
      applied: [],
      baselined: [],
      alreadyApplied: [],
      seeded: false,
    };

    for (const migration of migrations) {
      if (applied.has(migration.name)) {
        result.alreadyApplied.push(migration.name);
        continue;
      }

      const signature = signatureState(migration.name, objects);
      if (signature?.complete) {
        await recordMigration(client, migration, true);
        result.baselined.push(migration.name);
        logger.info(
          `Migration ${migration.name} already exists in the database; recorded as baseline.`,
        );
        continue;
      }
      if (signature && signature.present.length > 0) {
        throw new Error(
          `Migration ${migration.name} is only partially present in the database ` +
            `(missing: ${signature.missing.join(', ')}). ` +
            'Fix the schema manually; automatic migration will not overwrite it.',
        );
      }

      try {
        await client.query('BEGIN');
        await client.query(stripOuterTransactionMarkers(migration.sql));
        await recordMigration(client, migration, false);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw new Error(
          `Migration ${migration.name} failed and was rolled back: ${
            err instanceof Error ? err.message : String(err)
          }`,
          { cause: err },
        );
      }
      result.applied.push(migration.name);
      logger.info(`Applied migration ${migration.name}.`);
    }

    if (seedSql) {
      try {
        await client.query('BEGIN');
        await client.query(seedSql);
        await client.query('COMMIT');
        result.seeded = true;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw new Error(
          `Database seed failed and was rolled back: ${
            err instanceof Error ? err.message : String(err)
          }`,
          { cause: err },
        );
      }
    }

    return result;
  } finally {
    if (locked) {
      await client
        .query('SELECT pg_advisory_unlock(hashtext($1))', [LOCK_NAME])
        .catch(() => undefined);
    }
    client.release();
  }
}
