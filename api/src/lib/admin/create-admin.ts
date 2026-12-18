import { env } from '../config/env';
import { Database } from '../db';
import { runMigrations } from '../migrations/migration-runner';
import { bootstrapAdmin } from './bootstrap-admin';

async function main(): Promise<void> {
  const pool = Database.getInstance().getPool();
  try {
    await runMigrations(pool);
    const result = await bootstrapAdmin(pool, env.admin);
    if (result.status === 'skipped') {
      process.exitCode = 2;
    }
  } finally {
    await pool.end();
  }
}

main().catch((err: unknown) => {
  console.error(
    'Admin bootstrap failed:',
    err instanceof Error ? err.message : err,
  );
  process.exit(1);
});
