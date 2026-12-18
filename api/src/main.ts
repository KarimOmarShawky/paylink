import { Server } from 'http';
import { startServer } from './bootstrap';
import { env } from './lib/config/env';
import { Database } from './lib/db';
import { bootstrapAdmin } from './lib/admin/bootstrap-admin';
import { runMigrations } from './lib/migrations/migration-runner';

const port = Number(process.env.PORT) || 3000;

let stopRelay: (() => void) | undefined;
let stopEventBus: (() => Promise<void>) | undefined;
let server: Server | undefined;

async function start(): Promise<void> {
  server = await startServer({
    port,
    runMigrationsOnStartup: env.db.runMigrationsOnStartup,
    runMigrations: () => runMigrations(Database.getInstance().getPool()),
    bootstrapAdmin: () =>
      bootstrapAdmin(Database.getInstance().getPool(), env.admin),
    // Load the app, event bus and reconciliation module only after
    // migrations: importing them wires schedulers, consumers and
    // event subscriptions that expect the schema to exist.
    createApp: async () => {
      const [{ createApp }, { appEventBus }, { logger }, reconciliation] =
        await Promise.all([
          import('./app.js'),
          import('./lib/events/event-bus.js'),
          import('./lib/logger/logger.js'),
          import('./modules/reconciliation/reconciliation.module.js'),
        ]);

      // Register consumers, create/confirm the Redis consumer group
      // and start the settlement outbox relay before accepting HTTP
      // traffic, so an upload cannot be XADDed before a group exists
      // and skipped. If Redis is down at boot, durable settlement
      // publishes re-ensure the group before XADD and fail into the
      // outbox instead of being hidden by in-process fallback.
      reconciliation.registerReconciliationModuleConsumer();
      try {
        await appEventBus.start();
      } catch (err) {
        logger.error('Failed to start event bus consumer', {
          error: err instanceof Error ? err.message : String(err),
        });
      }
      stopEventBus = () => appEventBus.stop();
      stopRelay = reconciliation.startReconciliationOutboxRelay();
      return createApp();
    },
  });
}

start().catch((err: unknown) => {
  console.error(
    'PayLink API failed to start:',
    err instanceof Error ? err.message : err,
  );
  process.exit(1);
});

function shutdown(): void {
  stopRelay?.();
  const stopBus = stopEventBus ? stopEventBus() : Promise.resolve();
  void stopBus.finally(() => {
    if (!server) {
      process.exit(0);
      return;
    }
    server.close(() => {
      process.exit(0);
    });
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
