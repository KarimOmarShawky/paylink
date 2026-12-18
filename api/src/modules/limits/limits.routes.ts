import { Router } from 'express';
import {
  requireAuth,
  requireRole,
} from '../../lib/auth/auth.middleware';
import { Database } from '../../lib/db';
import { AuditRepository } from '../audit/audit.repo';
import { AuditService } from '../audit/audit.service';
import { LimitsController } from './limits.controller';
import { LimitsRepository } from './limits.repo';
import { LimitsService } from './limits.service';

export function createLimitsRoutes(limitsService: LimitsService): Router {
  const controller = new LimitsController(limitsService);
  const routes = Router();

  routes.get('/', requireAuth, controller.getLimits);
  routes.patch(
    '/',
    requireAuth,
    requireRole('admin'),
    controller.updateLimits,
  );

  return routes;
}

const database = Database.getInstance();
const limitsRepository = new LimitsRepository(database.getPool());
const limitsService = new LimitsService(
  limitsRepository,
  database,
  new AuditService(new AuditRepository(database.getPool())),
);

export const limitsRoutes = createLimitsRoutes(limitsService);
