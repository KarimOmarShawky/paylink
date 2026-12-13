import { Router } from 'express';
import {
  requireAuth,
  requireRole,
} from '../../lib/auth/auth.middleware';
import { Database } from '../../lib/db';
import { FeeController } from './fee.controller';
import { FeeRepository } from './fee.repo';
import { FeeService } from './fee.service';

// Wire the fee module: repository -> service -> controller.
const database = Database.getInstance();
const feeRepository = new FeeRepository(database.getPool());
const feeService = new FeeService(feeRepository);
const feeController = new FeeController(feeService);

export const feeRoutes = Router();

feeRoutes.post('/calculate', requireAuth, feeController.calculateFee);
feeRoutes.get('/rules', requireAuth, feeController.listRules);
feeRoutes.patch( '/rules/:id', requireAuth, requireRole('admin'), feeController.updateRule,);
feeRoutes.get('/promotions', requireAuth, feeController.listPromotions);
feeRoutes.post('/promotions', requireAuth, requireRole('admin'), feeController.createPromotion,);
