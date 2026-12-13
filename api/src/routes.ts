import { Router } from 'express';
import { ledgerRoutes } from './modules/ledger/ledger.routes';
import { paymentsRoutes } from './modules/payments/payments.routes';
import { userRoutes } from './modules/user/routes';
import { walletRoutes } from './modules/wallet/wallet.routes';

export const router = Router();

router.use('/users', userRoutes);
router.use('/wallets', walletRoutes);
router.use('/wallets', ledgerRoutes);
router.use('/payments', paymentsRoutes);
