import { Router } from 'express';
import {
  requireAuth,
  requireRole,
} from '../../lib/auth/auth.middleware';
import { Database } from '../../lib/db';
import { AuditRepository } from '../audit/audit.repo';
import { AuditService } from '../audit/audit.service';
import { ReconciliationController } from './reconciliation.controller';
import { ReconciliationRepository } from './reconciliation.repo';
import { ReconciliationService } from './reconciliation.service';

const database = Database.getInstance();
const reconciliationService = new ReconciliationService(
  new ReconciliationRepository(database.getPool()),
  database,
  new AuditService(new AuditRepository(database.getPool())),
);
const reconciliationController = new ReconciliationController(
  reconciliationService,
);

export const reconciliationRoutes = Router();

// Settlement data and difference reports are staff-only.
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
