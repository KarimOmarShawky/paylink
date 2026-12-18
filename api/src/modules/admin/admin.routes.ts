import { Router } from 'express';
import { requireAuth, requireRole } from '../../lib/auth/auth.middleware';
import { Database } from '../../lib/db';
import { DailyTotalsController } from './daily-totals.controller';
import { DailyTotalsRepository } from './daily-totals.repo';
import { DailyTotalsService } from './daily-totals.service';

export function createAdminRoutes(service: DailyTotalsService): Router {
  const controller = new DailyTotalsController(service);
  const routes = Router();

  // FR-28 is explicitly an admin view. Support can search individual
  // payments and read audit/reconciliation data, but does not get the
  // business-wide daily totals.
  routes.get(
    '/daily-totals',
    requireAuth,
    requireRole('admin'),
    controller.getDailyTotals,
  );

  return routes;
}

const database = Database.getInstance();
export const adminRoutes = createAdminRoutes(
  new DailyTotalsService(
    new DailyTotalsRepository(database.getPool()),
  ),
);
