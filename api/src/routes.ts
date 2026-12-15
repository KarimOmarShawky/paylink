import { Router } from 'express';
import { billerRoutes } from './modules/biller/biller.routes';
import { feeRoutes } from './modules/fee/fee.routes';
import { ledgerRoutes } from './modules/ledger/ledger.routes';
import { notificationRoutes } from './modules/notification/notification.routes';
import { paymentsRoutes } from './modules/payments/payments.routes';
import { userRoutes } from './modules/user/routes';
import { walletRoutes } from './modules/wallet/wallet.routes';

export const router = Router();

router.use('/users', userRoutes);
router.use('/wallets', walletRoutes);
router.use('/wallets', ledgerRoutes);
router.use('/fees', feeRoutes);
router.use('/payments', paymentsRoutes);
router.use('/notifications', notificationRoutes);
router.use('/billers', billerRoutes);
