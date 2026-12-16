import { Router } from 'express';
import {
  requireAuth,
  requireRole,
} from '../../lib/auth/auth.middleware';
import { Database } from '../../lib/db';
import { AuditController } from './audit.controller';
import { AuditRepository } from './audit.repo';
import { AuditService } from './audit.service';

const database = Database.getInstance();
const auditService = new AuditService(
  new AuditRepository(database.getPool()),
);
const auditController = new AuditController(auditService);

export const auditRoutes = Router();

// The audit log contains every customer's money movements: staff only.
auditRoutes.get(
  '/',
  requireAuth,
  requireRole('support', 'admin'),
  auditController.list,
);
