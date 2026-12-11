import { Router } from 'express';
import { requireAuth } from '../../lib/auth/auth.middleware';
import { Database } from '../../lib/db';
import { WalletRepository } from '../wallet/wallet.repo';
import { LedgerController } from './ledger.controller';
import { LedgerRepository } from './ledger.repo';
import { LedgerService } from './ledger.service';

// Wire the ledger module: repositories -> service -> controller.
const database = Database.getInstance();
const walletRepository = new WalletRepository(database.getPool());
const ledgerRepository = new LedgerRepository(database.getPool());
const ledgerService = new LedgerService(walletRepository, ledgerRepository);
const ledgerController = new LedgerController(ledgerService);

export const ledgerRoutes = Router();

ledgerRoutes.get('/:userId/balance', requireAuth, ledgerController.getBalance);
ledgerRoutes.get('/:userId/history', requireAuth, ledgerController.getHistory);
