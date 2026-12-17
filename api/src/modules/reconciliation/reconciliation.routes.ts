import { Router } from 'express';
import {
  requireAuth,
  requireRole,
} from '../../lib/auth/auth.middleware';
import { Database } from '../../lib/db';
import { AuditRepository } from '../audit/audit.repo';
import { AuditService } from '../audit/audit.service';
import { ReconciliationController } from './reconciliation.controller';
import { registerReconciliationConsumer } from './reconciliation.consumer';
import { ReconciliationRepository } from './reconciliation.repo';
import { ReconciliationService } from './reconciliation.service';

const database = Database.getInstance();
const reconciliationRepository = new ReconciliationRepository(database.getPool());
const reconciliationService = new ReconciliationService(
  reconciliationRepository,
  database,
  new AuditService(new AuditRepository(database.getPool())),
);

registerReconciliationConsumer(reconciliationService);

const reconciliationController = new ReconciliationController(
  reconciliationService,
 );

export const reconciliationRoutes = Router();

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
