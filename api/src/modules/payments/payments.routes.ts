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
import { AuditRepository } from '../audit/audit.repo';
import { AuditService } from '../audit/audit.service';
import { LimitsRepository } from '../limits/limits.repo';
import { LimitsService } from '../limits/limits.service';
import {
  createDefaultBillerExecutor,
  createDefaultBillerStatusQuery,
} from '../biller_integration';
import { VelocityService } from '../fraud/velocity.service';
import {
  paymentEvents,
  publishPaymentSettledFromPayment,
} from '../notification/notification.payment-events';
import { PAYMENT_CONFIG } from './payments.config';

// Wire the payments module: repositories -> service -> controller.
// Nada's Fees module is plugged in as the fee calculator below (fee +
// agent commission), and the real Biller Integration adapters
// (ElectroCo/AquaCo/TopUpNet) execute and re-query payments; the
// simulated biller is no longer used by the running API.
export function createPaymentsFeeCalculator(
  feeService: Pick<FeeService, 'calculateFee'>,
): FeeCalculator {
  return async (input, authUser) => {
    const result = await feeService.calculateFee({
      // Seeded fee rules use lowercase service types (electricity, water,
      // mobile_topup, internet); match them regardless of client casing.
      serviceType: input.serviceCode.toLowerCase(),
      billerCode: input.billerCode,
      amount: input.amount,
      isAgentAssisted: authUser?.role === 'agent',
    });
    return {
      feeAmount: result.feeAmount,
      commissionAmount: result.commissionAmount,
    };
  };
}

export function createPaymentsRoutes(paymentsService: PaymentsService): Router {
  const controller = new PaymentsController(paymentsService);
  const routes = Router();

  routes.post(
    '/',
    requireAuth,
    idempotencyMiddleware({ required: true }),
    controller.createPayment,
  );

  // Resolving an Unknown/stuck payment moves money by hand: staff only.
  routes.post(
    '/:reference/resolve',
    requireAuth,
    requireRole('support', 'admin'),
    controller.resolvePayment,
  );

  routes.get('/:reference', requireAuth, controller.getPayment);

  return routes;
}

const database = Database.getInstance();
const feeRepository = new FeeRepository(database.getPool());
const feeService = new FeeService(feeRepository);
const limitsService = new LimitsService(
  new LimitsRepository(database.getPool()),
);

const feeCalculator = createPaymentsFeeCalculator(feeService);

const paymentsRepository = new PaymentsRepository(database.getPool());
const walletRepository = new WalletRepository(database.getPool());
const ledgerRepository = new LedgerRepository(database.getPool());
const paymentsService = new PaymentsService(
  paymentsRepository,
  walletRepository,
  ledgerRepository,
  database,
  feeCalculator,
  createDefaultBillerExecutor(),
  createDefaultBillerStatusQuery(),
  PAYMENT_CONFIG,
  {
    // FR-19 velocity + FR-24 limits + FR-25 audit + FR-22 event publisher, wired for real here.
    velocity: new VelocityService(paymentsRepository, {
      maxPayments: PAYMENT_CONFIG.velocityMaxPayments,
      windowSeconds: PAYMENT_CONFIG.velocityWindowSeconds,
      blockMinutes: PAYMENT_CONFIG.velocityBlockMinutes,
    }),
    audit: new AuditService(new AuditRepository(database.getPool())),
    publishPaymentSettled: (payment, options) =>
      publishPaymentSettledFromPayment(payment, paymentEvents, options),
    getLimits: (executor) => limitsService.getLimits(executor),
  },
);

export const paymentsRoutes = createPaymentsRoutes(paymentsService);

// Recovery + Unknown re-query sweep (stuck sent_to_biller -> Unknown,
// re-query after 1/5/15 minutes). Interval and delays are config.
startPaymentRecoveryScheduler(paymentsService);
