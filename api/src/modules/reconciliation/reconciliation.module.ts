import { Router } from 'express';
import { requireAuth, requireRole } from '../../lib/auth/auth.middleware';
import { Database } from '../../lib/db';
import { env } from '../../lib/config/env';
import { logger } from '../../lib/logger/logger';
import { AuditRepository } from '../audit/audit.repo';
import { AuditService } from '../audit/audit.service';
import { BillerRepository } from '../biller/biller.repository';
import { LedgerRepository } from '../ledger/ledger.repo';
import { PaymentsRepository } from '../payments/payments.repo';
import { PaymentsService } from '../payments/payments.service';
import { WalletRepository } from '../wallet/wallet.repo';
import { registerReconciliationConsumer } from './reconciliation.consumer';
import { ReconciliationController } from './reconciliation.controller';
import { ReconciliationRepository } from './reconciliation.repo';
import { ReconciliationService } from './reconciliation.service';

// Composition root for the reconciliation module. Importing this file
// builds the routes but does not subscribe the event consumer or start
// the outbox relay; main.ts does both explicitly before HTTP traffic.
const database = Database.getInstance();
const auditService = new AuditService(
  new AuditRepository(database.getPool()),
);

// Resolution-only Payment Processing instance. Fee/executor/status
// functions throw instead of falling back to simulated defaults:
// reconciliation settles from the fee/commission snapshot already on
// the payment and must never call or simulate a biller.
const paymentResolver = new PaymentsService(
  new PaymentsRepository(database.getPool()),
  new WalletRepository(database.getPool()),
  new LedgerRepository(database.getPool()),
  database,
  () => {
    throw new Error('Fee calculation is not available in reconciliation');
  },
  async () => {
    throw new Error('Biller execution is not available in reconciliation');
  },
  async () => {
    throw new Error('Biller status query is not available in reconciliation');
  },
  undefined,
  { audit: auditService },
);

const reconciliationService = new ReconciliationService(
  new ReconciliationRepository(database.getPool()),
  database,
  auditService,
  undefined,
  {
    resolver: paymentResolver,
    billerExists: async (billerCode) =>
      (await new BillerRepository(database.getPool()).findByCode(
        billerCode,
      )) !== null,
    relayMaxAttempts: env.reconciliation.relayMaxAttempts,
    relayUnprocessedGraceSeconds:
      env.reconciliation.relayUnprocessedGraceSeconds,
    relayLeaseSeconds: env.reconciliation.relayLeaseSeconds,
  },
);
const reconciliationController = new ReconciliationController(
  reconciliationService,
);

export function registerReconciliationModuleConsumer(): () => void {
  return registerReconciliationConsumer(reconciliationService);
}

// Outbox relay: recover settlement intakes that did not reach Redis
// or produced no report, and resolution notifications whose durable
// publish failed. Runs once at startup, then on an interval;
// overlapping runs are safe because rows are claimed with a lease
// and notification dedupe prevents a second customer message.
export function startReconciliationOutboxRelay(): () => void {
  let running = false;
  const run = async (): Promise<void> => {
    if (running) return;
    running = true;
    try {
      await reconciliationService.publishPendingSettlementEvents();
      await reconciliationService.recoverPendingResolutionNotifications();
    } catch (err) {
      logger.error('Settlement outbox relay failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      running = false;
    }
  };
  void run();
  const timer = setInterval(
    () => void run(),
    env.reconciliation.relayIntervalMs,
  );
  timer.unref();
  return () => clearInterval(timer);
}

export const reconciliationRoutes = Router();

// Settlement data and difference reports are staff-only.
reconciliationRoutes.post(
  '/settlement-files',
  requireAuth,
  requireRole('support', 'admin'),
  reconciliationController.receiveSettlementFile,
);
reconciliationRoutes.post(
  '/reports',
  requireAuth,
  requireRole('support', 'admin'),
  reconciliationController.createReport,
);
reconciliationRoutes.get(
  '/reports',
  requireAuth,
  requireRole('support', 'admin'),
  reconciliationController.listReports,
);
reconciliationRoutes.get(
  '/reports/:id',
  requireAuth,
  requireRole('support', 'admin'),
  reconciliationController.getReport,
);
