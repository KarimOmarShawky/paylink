import { Router } from 'express';
import { requireAuth, requireRole } from '../../lib/auth/auth.middleware';
import { Database } from '../../lib/db';
import { BillerController } from './biller.controller';
import { BillerRepository } from './biller.repository';
import { BillerService } from './biller.service';

const billerRepository = new BillerRepository(Database.getInstance().getPool());
const billerService = new BillerService(billerRepository);
const billerController = new BillerController(billerService);

export const billerRoutes = Router();

// Authenticated customers can browse only active billers and services.
billerRoutes.get('/catalog', requireAuth, billerController.getActiveCatalog);

// All catalog-management operations are admin-only.
billerRoutes.post('/', requireAuth, requireRole('admin'), billerController.createBiller);
billerRoutes.get('/', requireAuth, requireRole('admin'), billerController.getAllBillers);
billerRoutes.get('/:id', requireAuth, requireRole('admin'), billerController.getBiller);
billerRoutes.patch('/:id', requireAuth, requireRole('admin'), billerController.updateBiller);

billerRoutes.post('/services', requireAuth, requireRole('admin'), billerController.createService);
billerRoutes.get('/:billerId/services', requireAuth, requireRole('admin'), billerController.getServices);
billerRoutes.patch('/services/:id', requireAuth, requireRole('admin'), billerController.updateService);

billerRoutes.post('/input-fields', requireAuth, requireRole('admin'), billerController.createInputField);
billerRoutes.get('/services/:serviceId/input-fields', requireAuth, requireRole('admin'), billerController.getInputFields);
billerRoutes.patch('/input-fields/:id', requireAuth, requireRole('admin'), billerController.updateInputField);