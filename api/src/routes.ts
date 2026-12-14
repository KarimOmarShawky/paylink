import { Router } from 'express';
import { auditRoutes } from './modules/audit/audit.routes';
import { feeRoutes } from './modules/fee/fee.routes';
import { ledgerRoutes } from './modules/ledger/ledger.routes';
import { paymentsRoutes } from './modules/payments/payments.routes';
import { reconciliationRoutes } from './modules/reconciliation/reconciliation.routes';
import { userRoutes } from './modules/user/routes';
import { walletRoutes } from './modules/wallet/wallet.routes';

export const router = Router();

router.use('/users', userRoutes);
router.use('/wallets', walletRoutes);
router.use('/wallets', ledgerRoutes);
router.use('/fees', feeRoutes);
router.use('/payments', paymentsRoutes);
router.use('/audit-logs', auditRoutes);
router.use('/reconciliation', reconciliationRoutes);
