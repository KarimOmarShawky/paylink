import { Router } from 'express';
import { requireAuth } from '../../lib/auth/auth.middleware';
import { Database } from '../../lib/db';
import { idempotencyMiddleware } from '../../lib/idempotency/idempotency';
import { LedgerRepository } from '../ledger/ledger.repo';
import { WalletController } from './wallet.controller';
import { WalletRepository } from './wallet.repo';
import { WalletService } from './wallet.service';

// Wire the wallet module: repositories -> service -> controller.
const database = Database.getInstance();
const walletRepository = new WalletRepository(database.getPool());
const ledgerRepository = new LedgerRepository(database.getPool());
const walletService = new WalletService(
  walletRepository,
  ledgerRepository,
  database,
);
const walletController = new WalletController(walletService);

export const walletRoutes = Router();

walletRoutes.post(
  '/:userId/topup',
  requireAuth,
  idempotencyMiddleware({ required: true }),
  walletController.topUp,
);
