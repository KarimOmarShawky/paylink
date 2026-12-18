import { Database } from '../db';
import { runMigrations } from './migration-runner';

async function main(): Promise<void> {
  const pool = Database.getInstance().getPool();
  try {
    const result = await runMigrations(pool);
    console.log(
      `Migrations complete: ${result.applied.length} applied, ` +
        `${result.baselined.length} baselined, ` +
        `${result.alreadyApplied.length} already applied, ` +
        `seed ${result.seeded ? 'checked' : 'not present'}.`,
    );
  } finally {
    await pool.end();
  }
}

main().catch((err: unknown) => {
  console.error(
    'Migration failed:',
    err instanceof Error ? err.message : err,
  );
  process.exit(1);
});
