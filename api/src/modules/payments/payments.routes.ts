import { Router } from 'express';
import { requireAuth } from '../../lib/auth/auth.middleware';
import { Database } from '../../lib/db';
import { idempotencyMiddleware } from '../../lib/idempotency/idempotency';
import { LedgerRepository } from '../ledger/ledger.repo';
import { WalletRepository } from '../wallet/wallet.repo';
import { PaymentsController } from './payments.controller';
import { PaymentsRepository } from './payments.repo';
import { PaymentsService } from './payments.service';

// Wire the payments module: repositories -> service -> controller.
// The fee calculator and biller executor use their defaults for now;
// Nada's Fees module and the Biller Integration module plug in here
// when they are merged, without touching the payment flow.
const database = Database.getInstance();
const paymentsRepository = new PaymentsRepository(database.getPool());
const walletRepository = new WalletRepository(database.getPool());
const ledgerRepository = new LedgerRepository(database.getPool());
const paymentsService = new PaymentsService(
  paymentsRepository,
  walletRepository,
  ledgerRepository,
  database,
);
const paymentsController = new PaymentsController(paymentsService);

export const paymentsRoutes = Router();

paymentsRoutes.post(
  '/',
  requireAuth,
  idempotencyMiddleware({ required: true }),
  paymentsController.createPayment,
);

paymentsRoutes.get(
  '/:reference',
  requireAuth,
  paymentsController.getPayment,
);
