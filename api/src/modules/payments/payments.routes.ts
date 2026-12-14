import { Router } from 'express';
import { requireAuth, requireRole } from '../../lib/auth/auth.middleware';
import { Database } from '../../lib/db';
import { idempotencyMiddleware } from '../../lib/idempotency/idempotency';
import { LedgerRepository } from '../ledger/ledger.repo';
import { WalletRepository } from '../wallet/wallet.repo';
import { PaymentsController } from './payments.controller';
import { PaymentsRepository } from './payments.repo';
import { PaymentsService } from './payments.service';
import { startPaymentRecoveryScheduler } from './payments.scheduler';
import { FeeRepository } from '../fee/fee.repo';
import { FeeService } from '../fee/fee.service';
import type { FeeCalculator } from './payments.ports';

// Wire the payments module: repositories -> service -> controller.
// The fee calculator and biller executor use their defaults for now;
// Nada's Fees module and the Biller Integration module plug in here
// when they are merged, without touching the payment flow.
const database = Database.getInstance();
const feeRepository = new FeeRepository(database.getPool());
const feeService = new FeeService(feeRepository);

const feeCalculator: FeeCalculator = async (input, authUser) => {
  const result = await feeService.calculateFee({
    serviceType: input.serviceCode,
    billerCode: input.billerCode,
    amount: input.amount,
    isAgentAssisted: authUser?.role === 'agent',
  });
  return { feeAmount: result.feeAmount, commissionAmount: result.commissionAmount };
};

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

// Resolving an Unknown/stuck payment moves money by hand: staff only.
paymentsRoutes.post(
  '/:reference/resolve',
  requireAuth,
  requireRole('support', 'admin'),
  paymentsController.resolvePayment,
);

paymentsRoutes.get('/:reference', requireAuth, paymentsController.getPayment);

// Recovery + Unknown re-query sweep (stuck sent_to_biller -> Unknown,
// re-query after 1/5/15 minutes). Interval and delays are config.
startPaymentRecoveryScheduler(paymentsService);
