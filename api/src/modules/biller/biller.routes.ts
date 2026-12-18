import { Router } from 'express';
import { requireAuth, requireRole } from '../../lib/auth/auth.middleware';
import { Database } from '../../lib/db';
import { AuditRepository } from '../audit/audit.repo';
import { AuditService } from '../audit/audit.service';
import { FeeRepository } from '../fee/fee.repo';
import { FeeService } from '../fee/fee.service';
import { LedgerRepository } from '../ledger/ledger.repo';
import { PaymentsRepository } from '../payments/payments.repo';
import { PaymentsService } from '../payments/payments.service';
import { WalletRepository } from '../wallet/wallet.repo';
import {
  createBillerAdapterFactory,
  loadBillerIntegrationConfig,
} from '../biller_integration';
import { BillerCallbackRepository } from '../biller_integration/topupnet-callback.repository';
import { TopUpNetCallbackService } from '../biller_integration/topupnet-callback.service';
import {
  paymentEvents,
  publishPaymentSettledFromPayment,
} from '../notification/notification.payment-events';
import { BillInquiryService } from './bill-inquiry.service';
import { BillerController } from './biller.controller';
import { BillerRepository } from './biller.repository';
import { BillerService } from './biller.service';

// Wire the biller catalog, bill inquiry (FR-8) and the TopUpNet
// callback (FR-14). Inquiry quotes the fee through the real Fees
// module so the total shown is the total the payment will hold.
const database = Database.getInstance();
const pool = database.getPool();

const billerRepository = new BillerRepository(pool);
const billerService = new BillerService(
  billerRepository,
  database,
  new AuditService(new AuditRepository(pool)),
);

const feeService = new FeeService(new FeeRepository(pool));
const integrationConfig = loadBillerIntegrationConfig();

const billInquiryService = new BillInquiryService(
  billerRepository,
  createBillerAdapterFactory(integrationConfig),
  async ({ serviceType, billerCode, amount }) => {
    const result = await feeService.calculateFee({
      serviceType,
      billerCode,
      amount,
      isAgentAssisted: false,
    });
    return { feeAmount: result.feeAmount };
  },
);

// The callback settles through Payment Processing's own resolve path
// (wallet-then-payment lock order, hold charge/release, idempotent on
// final states). A second PaymentsService instance is safe here: this
// path uses neither the fee calculator nor the biller executor, and it
// starts no scheduler. The internal 'support' actor is the system
// acting on the provider's signed answer, not a logged-in user.
const callbackPaymentsService = new PaymentsService(
  new PaymentsRepository(pool),
  new WalletRepository(pool),
  new LedgerRepository(pool),
  database,
  undefined,
  undefined,
  undefined,
  undefined,
  {
    publishPaymentSettled: (payment, options) =>
      publishPaymentSettledFromPayment(payment, paymentEvents, options),
  },
);
const topUpNetCallbackService = new TopUpNetCallbackService(
  new BillerCallbackRepository(pool),
  async (paymentReference, outcome) => {
    const settled = await callbackPaymentsService.resolveUnknown(
      { id: 'system:topupnet-callback', role: 'support' },
      paymentReference,
      outcome,
    );
    return { status: settled.status };
  },
  integrationConfig.topUpNetCallbackSecret,
);

const billerController = new BillerController(
  billerService,
  billInquiryService,
  topUpNetCallbackService,
);

export const billerRoutes = Router();

// Authenticated customers can browse only active billers and services.
billerRoutes.get('/catalog', requireAuth, billerController.getActiveCatalog);

// FR-8: bill inquiry (amount + fee + total) before paying.
billerRoutes.post('/inquiry', requireAuth, billerController.inquireBill);

// FR-14: TopUpNet's asynchronous callback. No user auth: the provider
// is authenticated by the shared secret checked in the service, and
// duplicates are ignored by callback_id (hard case 6).
billerRoutes.post('/topupnet/callback', billerController.topUpNetCallback);

// All catalog-management operations are admin-only.
billerRoutes.post('/', requireAuth, requireRole('admin'), billerController.createBiller);
billerRoutes.get('/', requireAuth, requireRole('admin'), billerController.getAllBillers);
billerRoutes.get('/:id', requireAuth, requireRole('admin'), billerController.getBiller);
billerRoutes.patch('/:id', requireAuth, requireRole('admin'), billerController.updateBiller);

billerRoutes.post('/services', requireAuth, requireRole('admin'), billerController.createService);
billerRoutes.get('/:billerId/services', requireAuth, requireRole('admin'), billerController.getServices);
billerRoutes.patch('/services/:id', requireAuth, requireRole('admin'), billerController.updateService);

billerRoutes.post('/input-fields', requireAuth, requireRole('admin'), billerController.createInputField);
billerRoutes.get('/services/:serviceId/input-fields', requireAuth, requireRole('admin'), billerController.getInputFields);
billerRoutes.patch('/input-fields/:id', requireAuth, requireRole('admin'), billerController.updateInputField);
