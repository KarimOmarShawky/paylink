import { createApp } from './app';
import { appEventBus } from './lib/events/event-bus';
import { logger } from './lib/logger/logger';
import {
  registerReconciliationModuleConsumer,
  startReconciliationOutboxRelay,
} from './modules/reconciliation/reconciliation.module';

const port = Number(process.env.PORT) || 3000;

let stopRelay: (() => void) | undefined;
let server: ReturnType<ReturnType<typeof createApp>['listen']> | undefined;

async function start(): Promise<void> {
  // Register consumers, create/confirm the Redis consumer group and
  // start the settlement outbox relay before accepting HTTP traffic,
  // so an upload cannot be XADDed before a group exists and skipped.
  // If Redis is down at boot, durable settlement publishes re-ensure
  // the group before XADD and fail into the outbox instead of being
  // hidden by in-process fallback.
  registerReconciliationModuleConsumer();
  try {
    await appEventBus.start();
  } catch (err) {
    logger.error('Failed to start event bus consumer', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
  stopRelay = startReconciliationOutboxRelay();
  server = createApp().listen(port, () => {
    console.log(`PayLink API listening on port ${port}`);
  });
}

void start();

function shutdown(): void {
  stopRelay?.();
  void appEventBus.stop().finally(() => {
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
