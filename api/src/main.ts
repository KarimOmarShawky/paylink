import { createApp } from './app';
import { appEventBus } from './lib/events/event-bus';
import { logger } from './lib/logger/logger';
import { registerReconciliationModuleConsumer } from './modules/reconciliation/reconciliation.module';

const port = Number(process.env.PORT) || 3000;

// Register event consumers before starting the bus so no settlement
// event is read before its handler exists.
registerReconciliationModuleConsumer();

const server = createApp().listen(port, () => {
  console.log(`PayLink API listening on port ${port}`);
  void appEventBus.start().catch((err: unknown) => {
    logger.error('Failed to start event bus consumer', {
      error: err instanceof Error ? err.message : String(err),
    });
  });
});

function shutdown(): void {
  void appEventBus.stop().finally(() => {
    server.close(() => {
      process.exit(0);
    });
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
