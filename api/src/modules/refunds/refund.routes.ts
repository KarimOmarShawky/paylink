import { Router } from 'express';
import { requireAuth, requireRole } from '../../lib/auth/auth.middleware';
import { Database } from '../../lib/db';
import { idempotencyMiddleware } from '../../lib/idempotency/idempotency';
import { LedgerRepository } from '../ledger/ledger.repo';
import { WalletRepository } from '../wallet/wallet.repo';
import { AuditRepository } from '../audit/audit.repo';
import { AuditService } from '../audit/audit.service';
import { RefundController } from './refund.controller';
import { RefundRepository } from './refund.repo';
import { RefundService } from './refund.service';

const database = Database.getInstance();
const refundRepository = new RefundRepository(database.getPool());
const walletRepository = new WalletRepository(database.getPool());
const ledgerRepository = new LedgerRepository(database.getPool());
const refundService = new RefundService(
  refundRepository,
  walletRepository,
  ledgerRepository,
  database,
  new AuditService(new AuditRepository(database.getPool())),
);
const refundController = new RefundController(refundService);

export const refundRoutes = Router();
refundRoutes.post('/', requireAuth, idempotencyMiddleware({ required: true }), refundController.createRequest);
refundRoutes.get('/', requireAuth, refundController.listRequests);
refundRoutes.patch('/:id/review', requireAuth, requireRole('support', 'admin'), idempotencyMiddleware({ required: true }), refundController.reviewRequest);
