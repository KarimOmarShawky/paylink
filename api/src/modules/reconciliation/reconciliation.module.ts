import { Router } from 'express';
import { requireAuth, requireRole } from '../../lib/auth/auth.middleware';
import { Database } from '../../lib/db';
import { AuditRepository } from '../audit/audit.repo';
import { AuditService } from '../audit/audit.service';
import { registerReconciliationConsumer } from './reconciliation.consumer';
import { ReconciliationController } from './reconciliation.controller';
import { ReconciliationRepository } from './reconciliation.repo';
import { ReconciliationService } from './reconciliation.service';

// Composition root for the reconciliation module. Importing this file
// builds the routes but does not subscribe the event consumer; main.ts
// registers the consumer explicitly before starting the event bus.
const database = Database.getInstance();
const reconciliationService = new ReconciliationService(
  new ReconciliationRepository(database.getPool()),
  database,
  new AuditService(new AuditRepository(database.getPool())),
);
const reconciliationController = new ReconciliationController(
  reconciliationService,
);

export function registerReconciliationModuleConsumer(): () => void {
  return registerReconciliationConsumer(reconciliationService);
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
