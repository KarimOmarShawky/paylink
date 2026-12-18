import { Router } from 'express';
import { adminRoutes } from './modules/admin/admin.routes';
import { auditRoutes } from './modules/audit/audit.routes';
import { billerRoutes } from './modules/biller/biller.routes';
import { feeRoutes } from './modules/fee/fee.routes';
import { limitsRoutes } from './modules/limits/limits.routes';
import { ledgerRoutes } from './modules/ledger/ledger.routes';
import { notificationRoutes } from './modules/notification/notification.routes';
import { paymentsRoutes } from './modules/payments/payments.routes';
import { reconciliationRoutes } from './modules/reconciliation/reconciliation.routes';
import { refundRoutes } from './modules/refunds/refund.routes';
import { userRoutes } from './modules/user/routes';
import { walletRoutes } from './modules/wallet/wallet.routes';

export const router = Router();

router.use('/users', userRoutes);
router.use('/wallets', walletRoutes);
router.use('/wallets', ledgerRoutes);
router.use('/fees', feeRoutes);
router.use('/limits', limitsRoutes);
router.use('/payments', paymentsRoutes);
router.use('/notifications', notificationRoutes);
router.use('/billers', billerRoutes);
router.use('/refunds', refundRoutes);
router.use('/audit-logs', auditRoutes);
router.use('/reconciliation', reconciliationRoutes);
router.use('/admin', adminRoutes);

