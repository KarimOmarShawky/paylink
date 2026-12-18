import { mkdtemp, rm, writeFile } from 'fs/promises';
import os from 'os';
import path from 'path';
import {
  discoverMigrationFiles,
  migrationChecksum,
  runMigrations,
  sortMigrationFiles,
  stripOuterTransactionMarkers,
} from './migration-runner';

interface FakeState {
  applied: Array<{ name: string; checksum: string; baseline?: boolean }>;
  tables: string[];
  columns: string[];
  indexes: string[];
  constraints: string[];
  failSqlContaining?: string;
  lockAvailable?: boolean;
}

function fakePool(state: FakeState) {
  const queries: Array<{ sql: string; params?: unknown[] }> = [];
  const client = {
    query: jest.fn(async (sql: string, params?: unknown[]) => {
      queries.push({ sql, params });
      if (sql.includes('pg_try_advisory_lock')) {
        return { rows: [{ locked: state.lockAvailable ?? true }] };
      }
      if (sql.includes('FROM schema_migrations')) {
        return { rows: state.applied };
      }
      if (sql.includes('information_schema.tables')) {
        return { rows: state.tables.map((name) => ({ name })) };
      }
      if (sql.includes('information_schema.columns')) {
        return { rows: state.columns.map((name) => ({ name })) };
      }
      if (sql.includes('FROM pg_indexes')) {
        return { rows: state.indexes.map((name) => ({ name })) };
      }
      if (sql.includes('FROM pg_constraint')) {
        return { rows: state.constraints.map((name) => ({ name })) };
      }
      if (sql.includes('INSERT INTO schema_migrations')) {
        state.applied.push({
          name: String(params?.[0]),
          checksum: String(params?.[1]),
          baseline: Boolean(params?.[2]),
        });
        return { rows: [] };
      }
      if (
        state.failSqlContaining &&
        sql.includes(state.failSqlContaining)
      ) {
        throw new Error('syntax error at or near "BROKEN"');
      }
      return { rows: [] };
    }),
    release: jest.fn(),
  };
  return {
    pool: { connect: jest.fn(async () => client) } as never,
    client,
    queries,
  };
}

const quiet = { info: jest.fn(), warn: jest.fn() };
const noSleep = async () => undefined;

describe('migration discovery', () => {
  it('sorts by numeric prefix and discovers 011 and 012 automatically', async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'paylink-migrations-'));
    try {
      await writeFile(path.join(directory, '012_reconciliation_processed_events.sql'), 'SELECT 12;');
      await writeFile(path.join(directory, '011_notification_dedupe_index.sql'), 'SELECT 11;');
      await writeFile(path.join(directory, '002_wallet.sql'), 'SELECT 2;');
      await writeFile(path.join(directory, '010_audit.sql'), 'SELECT 10;');
      await writeFile(path.join(directory, 'seed.sql'), 'SELECT seed;');
      await writeFile(path.join(directory, 'README.md'), 'ignore');

      const discovered = await discoverMigrationFiles(directory);

      expect(discovered.migrations.map((migration) => migration.name)).toEqual([
        '002_wallet.sql',
        '010_audit.sql',
        '011_notification_dedupe_index.sql',
        '012_reconciliation_processed_events.sql',
      ]);
      expect(discovered.seedSql).toBe('SELECT seed;');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('rejects duplicate migration numbers', () => {
    expect(() =>
      sortMigrationFiles([
        { name: '011_first.sql', sql: 'SELECT 1;' },
        { name: '011_second.sql', sql: 'SELECT 2;' },
      ]),
    ).toThrow('Duplicate migration number 011');
  });
});

describe('runMigrations', () => {
  it('applies pending migrations in order, records them, seeds, and unlocks', async () => {
    const state: FakeState = {
      applied: [],
      tables: [],
      columns: [],
      indexes: [],
      constraints: [],
    };
    const { pool, queries } = fakePool(state);
    const migrations = [
      { name: '011_future.sql', sql: 'CREATE TABLE future_table (id int);' },
      { name: '001_user.sql', sql: 'CREATE TABLE users (id uuid);' },
      { name: '002_wallet.sql', sql: 'CREATE TABLE wallets (id uuid);' },
    ];

    const result = await runMigrations(pool, {
      migrations,
      seedSql: 'INSERT INTO billers DEFAULT VALUES;',
      logger: quiet,
      sleep: noSleep,
    });

    expect(result).toEqual({
      applied: ['001_user.sql', '002_wallet.sql', '011_future.sql'],
      baselined: [],
      alreadyApplied: [],
      seeded: true,
    });
    expect(state.applied.map((row) => row.name)).toEqual(result.applied);
    const executedSql = queries.map((query) => query.sql).join('\n');
    expect(executedSql.indexOf('CREATE TABLE users')).toBeLessThan(
      executedSql.indexOf('CREATE TABLE wallets'),
    );
    expect(executedSql.indexOf('CREATE TABLE wallets')).toBeLessThan(
      executedSql.indexOf('CREATE TABLE future_table'),
    );
    expect(executedSql).toContain('pg_advisory_unlock');
  });

  it('does not re-run migrations already recorded', async () => {
    const migration = {
      name: '001_user.sql',
      sql: 'CREATE TABLE users (id uuid);',
    };
    const state: FakeState = {
      applied: [
        { name: migration.name, checksum: migrationChecksum(migration.sql) },
      ],
      tables: ['users'],
      columns: [],
      indexes: [],
      constraints: [],
    };
    const { pool, queries } = fakePool(state);

    const result = await runMigrations(pool, {
      migrations: [migration],
      seedSql: null,
      logger: quiet,
      sleep: noSleep,
    });

    expect(result.alreadyApplied).toEqual(['001_user.sql']);
    expect(result.applied).toEqual([]);
    expect(queries.some((query) => query.sql === migration.sql)).toBe(false);
  });

  it('baselines a complete manually migrated schema without re-running it', async () => {
    const migration = {
      name: '002_wallet.sql',
      sql: 'CREATE TABLE wallets (id uuid, user_id uuid);',
    };
    const state: FakeState = {
      applied: [],
      tables: ['wallets'],
      columns: ['wallets.id', 'wallets.user_id'],
      indexes: [],
      constraints: [],
    };
    const { pool, queries } = fakePool(state);

    const result = await runMigrations(pool, {
      migrations: [migration],
      seedSql: null,
      logger: quiet,
      sleep: noSleep,
    });

    expect(result.baselined).toEqual(['002_wallet.sql']);
    expect(state.applied[0].baseline).toBe(true);
    expect(queries.some((query) => query.sql === migration.sql)).toBe(false);
  });

  it('baselines manually applied 011 and 012 without re-running them', async () => {
    const state: FakeState = {
      applied: [],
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
        'uq_notifications_payment_event_channel',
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
    };
    const { pool, queries } = fakePool(state);
    const migrations = [
      {
        name: '012_reconciliation_processed_events.sql',
        sql: 'BEGIN; CREATE TABLE reconciliation_processed_events (event_id uuid); COMMIT;',
      },
      {
        name: '011_notification_dedupe_index.sql',
        sql: 'CREATE UNIQUE INDEX uq_notifications_payment_event_channel ON notifications (payment_id);',
      },
    ];

    const result = await runMigrations(pool, {
      migrations,
      seedSql: null,
      logger: quiet,
      sleep: noSleep,
    });

    expect(result.baselined).toEqual([
      '011_notification_dedupe_index.sql',
      '012_reconciliation_processed_events.sql',
    ]);
    expect(result.applied).toEqual([]);
    expect(
      queries.some((query) =>
        migrations.some((migration) => query.sql === migration.sql),
      ),
    ).toBe(false);
  });

  it('stops on a partially present known migration instead of overwriting it', async () => {
    const state: FakeState = {
      applied: [],
      tables: ['wallets'],
      columns: ['wallets.id'],
      indexes: [],
      constraints: [],
    };
    const { pool, queries } = fakePool(state);

    await expect(
      runMigrations(pool, {
        migrations: [
          {
            name: '002_wallet.sql',
            sql: 'CREATE TABLE wallets (id uuid, user_id uuid);',
          },
        ],
        seedSql: null,
        logger: quiet,
        sleep: noSleep,
      }),
    ).rejects.toThrow('only partially present');
    expect(
      queries.some((query) => query.sql.startsWith('CREATE TABLE wallets')),
    ).toBe(false);
    expect(queries.map((query) => query.sql).join('\n')).toContain(
      'pg_advisory_unlock',
    );
  });

  it('rolls back and names a failed migration', async () => {
    const state: FakeState = {
      applied: [],
      tables: [],
      columns: [],
      indexes: [],
      constraints: [],
      failSqlContaining: 'BROKEN',
    };
    const { pool, queries } = fakePool(state);

    await expect(
      runMigrations(pool, {
        migrations: [{ name: '011_future.sql', sql: 'BROKEN SQL;' }],
        seedSql: 'SELECT seed;',
        logger: quiet,
        sleep: noSleep,
      }),
    ).rejects.toThrow('Migration 011_future.sql failed and was rolled back');
    expect(state.applied).toEqual([]);
    expect(queries.map((query) => query.sql)).toContain('ROLLBACK');
    expect(queries.some((query) => query.sql === 'SELECT seed;')).toBe(false);
  });

  it('rejects a migration edited after it was applied', async () => {
    const state: FakeState = {
      applied: [{ name: '001_user.sql', checksum: 'old-checksum' }],
      tables: ['users'],
      columns: [],
      indexes: [],
      constraints: [],
    };
    const { pool } = fakePool(state);

    await expect(
      runMigrations(pool, {
        migrations: [
          { name: '001_user.sql', sql: 'CREATE TABLE users (id uuid);' },
        ],
        seedSql: null,
        logger: quiet,
        sleep: noSleep,
      }),
    ).rejects.toThrow('changed after it was applied');
  });

  it('times out clearly when another instance holds the migration lock', async () => {
    const state: FakeState = {
      applied: [],
      tables: [],
      columns: [],
      indexes: [],
      constraints: [],
      lockAvailable: false,
    };
    const { pool } = fakePool(state);
    let now = 0;

    await expect(
      runMigrations(pool, {
        migrations: [],
        seedSql: null,
        lockTimeoutMs: 10,
        lockRetryMs: 5,
        logger: quiet,
        sleep: async (ms) => {
          now += ms;
        },
        now: () => now,
      }),
    ).rejects.toThrow('Timed out waiting 10ms for the migration lock');
  });
});

describe('stripOuterTransactionMarkers', () => {
  it('removes standalone BEGIN;/COMMIT; lines only', () => {
    const sql = [
      '-- header',
      'BEGIN;',
      'CREATE TABLE t (id int);',
      'DO $$ BEGIN RAISE NOTICE \'x\'; END $$;',
      '  commit ;  ',
      '',
    ].join('\n');
    const stripped = stripOuterTransactionMarkers(sql);
    expect(stripped).not.toMatch(/^\s*BEGIN\s*;/im);
    expect(stripped).not.toMatch(/^\s*COMMIT\s*;/im);
    expect(stripped).toContain('CREATE TABLE t (id int);');
    // PL/pgSQL block markers are not standalone transaction markers.
    expect(stripped).toContain("DO $$ BEGIN RAISE NOTICE 'x'; END $$;");
  });

  it('leaves a migration without transaction markers unchanged', () => {
    const sql = 'CREATE TABLE t (id int);\n';
    expect(stripOuterTransactionMarkers(sql)).toBe(sql);
  });
});

describe('runMigrations with a self-wrapping migration (012 shape)', () => {
  it('runs BEGIN;/COMMIT; file inside the runner transaction and records it before COMMIT', async () => {
    const state: FakeState = {
      applied: [],
      tables: [],
      columns: [],
      indexes: [],
      constraints: [],
    };
    const { pool, queries } = fakePool(state);
    const sql =
      'BEGIN;\nCREATE TABLE reconciliation_processed_events (event_id uuid);\nCOMMIT;\n';

    const result = await runMigrations(pool, {
      migrations: [
        { name: '013_self_wrapping.sql', sql },
      ],
      seedSql: null,
      logger: quiet,
      sleep: noSleep,
    });

    expect(result.applied).toEqual(['013_self_wrapping.sql']);
    const sent = queries.map((query) => query.sql);
    // Exactly one BEGIN and one COMMIT reach the database: the runner's.
    expect(sent.filter((q) => q === 'BEGIN')).toHaveLength(1);
    expect(sent.filter((q) => q === 'COMMIT')).toHaveLength(1);
    const body = sent.find((q) =>
      q.includes('CREATE TABLE reconciliation_processed_events'),
    );
    expect(body).toBeDefined();
    expect(body).not.toMatch(/^\s*BEGIN\s*;/im);
    expect(body).not.toMatch(/^\s*COMMIT\s*;/im);
    // schema_migrations row is written between BEGIN and COMMIT, and the
    // recorded checksum still covers the original file contents.
    const beginAt = sent.indexOf('BEGIN');
    const insertAt = sent.findIndex((q) =>
      q.includes('INSERT INTO schema_migrations'),
    );
    const commitAt = sent.indexOf('COMMIT');
    expect(beginAt).toBeLessThan(insertAt);
    expect(insertAt).toBeLessThan(commitAt);
    expect(state.applied[0].checksum).toBe(migrationChecksum(sql));
  });
});
