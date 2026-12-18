const cacheStore = new Map<string, string>();
jest.mock('../../lib/cache/init', () => ({
  cacheProvider: {
    get: async (key: string) => cacheStore.get(key) ?? null,
    set: async (key: string, value: string) => {
      cacheStore.set(key, value);
    },
  },
}));

import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { signAccessToken } from '../../lib/auth/jwt';
import { globalErrorHandler } from '../../lib/error/error.handler';
import { FeeModel, FeePromotion, FeeRule, ServiceType } from '../fee/fee.model';
import { FeeService } from '../fee/fee.service';
import { BalanceBucket, LedgerEntry, LedgerEntryType } from '../ledger/ledger.model';
import { Wallet } from '../wallet/wallet.model';
import { Payer, Payment, PaymentStateChange, PaymentStatus } from './payments.model';
import { createPaymentsFeeCalculator, createPaymentsRoutes } from './payments.routes';
import { PaymentsService } from './payments.service';

const agentUser = { id: 'agent-1', role: 'agent' };
const customerUser = { id: 'cust-1', role: 'customer' };
const supportUser = { id: 'support-1', role: 'support' };

class InMemoryFeeRepo {
  rules: FeeRule[] = [
    {
      id: 'r-elec',
      service_type: ServiceType.Electricity,
      biller_code: null,
      fee_model: FeeModel.Fixed,
      fixed_amount: '2.50',
      percentage_rate: null,
      min_fee: null,
      tier_threshold: null,
      lower_tier_fee: null,
      upper_tier_fee: null,
      commission_rate: '0.4000',
      is_active: true,
      created_at: new Date(),
      updated_at: new Date(),
    },
    {
      id: 'r-topup',
      service_type: ServiceType.MobileTopUp,
      biller_code: null,
      fee_model: FeeModel.Percentage,
      fixed_amount: null,
      percentage_rate: '1.5000',
      min_fee: '1.00',
      tier_threshold: null,
      lower_tier_fee: null,
      upper_tier_fee: null,
      commission_rate: '0.4000',
      is_active: true,
      created_at: new Date(),
      updated_at: new Date(),
    },
  ];
  promotions: FeePromotion[] = [];

  async findActiveRule(serviceType: string, billerCode: string | null = null) {
    const exact = billerCode
      ? this.rules.find(
          (r) =>
            r.is_active &&
            r.service_type === serviceType &&
            r.biller_code?.toLowerCase() === billerCode.toLowerCase(),
        )
      : undefined;
    if (exact) return exact;
    return (
      this.rules.find(
        (r) => r.is_active && r.service_type === serviceType && r.biller_code === null,
      ) ?? null
    );
  }

  async findActivePromotion(billerCode: string, serviceType: string, at: Date) {
    return (
      this.promotions.find(
        (p) =>
          p.is_active &&
          p.biller_code.toLowerCase() === billerCode.toLowerCase() &&
          (p.service_type === null || p.service_type === serviceType) &&
          p.start_at.getTime() <= at.getTime() &&
          p.end_at.getTime() >= at.getTime(),
      ) ?? null
    );
  }
}

class InMemoryWalletRepo {
  wallets: Wallet[] = [
    {
      id: 'wallet-agent',
      user_id: agentUser.id,
      created_at: new Date(),
      updated_at: new Date(),
    },
    {
      id: 'wallet-customer',
      user_id: customerUser.id,
      created_at: new Date(),
      updated_at: new Date(),
    },
  ];

  async findByUserIdForUpdate(userId: string) {
    return this.wallets.find((w) => w.user_id === userId) ?? null;
  }
}

class InMemoryLedgerRepo {
  entries: LedgerEntry[] = [];

  async insertEntry(
    _client: unknown,
    data: {
      wallet_id: string;
      type: LedgerEntryType;
      bucket: BalanceBucket;
      amount: string;
      reference: string | null;
    },
  ) {
    const entry: LedgerEntry = {
      id: `entry-${this.entries.length + 1}`,
      ...data,
      created_at: new Date(),
    };
    this.entries.push(entry);
    return entry;
  }

  async getBalance(walletId: string) {
    const sum = (bucket: BalanceBucket) =>
      (
        this.entries
          .filter((e) => e.wallet_id === walletId && e.bucket === bucket)
          .reduce((acc, e) => acc + Math.round(Number(e.amount) * 100), 0) / 100
      ).toFixed(2);
    return {
      available: sum(BalanceBucket.Available),
      held: sum(BalanceBucket.Held),
    };
  }
}

class InMemoryPaymentsRepo {
  payments: Payment[] = [];
  changes: PaymentStateChange[] = [];
  payers: Record<string, Payer> = {
    [agentUser.id]: {
      id: agentUser.id,
      role: 'agent',
      verification_level: 'verified',
      status: 'active',
      blocked_until: null,
    },
    [customerUser.id]: {
      id: customerUser.id,
      role: 'customer',
      verification_level: 'basic',
      status: 'active',
      blocked_until: null,
    },
  };

  async create(
    _client: unknown,
    data: Omit<
      Payment,
      | 'id'
      | 'status'
      | 'failure_reason'
      | 'unknown_since'
      | 'requery_attempts'
      | 'next_requery_at'
      | 'created_at'
      | 'updated_at'
    >,
  ) {
    const payment: Payment = {
      ...data,
      id: `pay-${this.payments.length + 1}`,
      status: PaymentStatus.Initiated,
      failure_reason: null,
      unknown_since: null,
      requery_attempts: 0,
      next_requery_at: null,
      created_at: new Date(),
      updated_at: new Date(),
    };
    this.payments.push(payment);
    return payment;
  }

  async findByIdempotencyKey(userId: string, key: string) {
    return (
      this.payments.find(
        (p) => p.user_id === userId && p.idempotency_key === key,
      ) ?? null
    );
  }

  async findByReference(reference: string) {
    return this.payments.find((p) => p.reference === reference) ?? null;
  }

  async findByReferenceForUpdate(reference: string) {
    return this.findByReference(reference);
  }

  async findDueUnknownRequeries(now: Date, limit: number) {
    return this.payments
      .filter(
        (p) =>
          p.status === PaymentStatus.Unknown &&
          p.next_requery_at !== null &&
          p.next_requery_at <= now,
      )
      .slice(0, limit);
  }

  async recordRequeryAttempt(
    _client: unknown,
    paymentId: string,
    attempts: number,
    nextRequeryAt: Date | null,
  ) {
    const p = this.payments.find((row) => row.id === paymentId);
    if (!p || p.status !== PaymentStatus.Unknown) return null;
    p.requery_attempts = attempts;
    p.next_requery_at = nextRequeryAt;
    p.updated_at = new Date();
    return p;
  }

  async updateStatus(
    _client: unknown,
    paymentId: string,
    from: PaymentStatus,
    to: PaymentStatus,
    failureReason: string | null = null,
    unknownSchedule?: { unknownSince: Date; nextRequeryAt: Date | null },
  ) {
    const p = this.payments.find((row) => row.id === paymentId && row.status === from);
    if (!p) return null;
    p.status = to;
    if (failureReason !== null) p.failure_reason = failureReason;
    if (unknownSchedule) {
      p.unknown_since = p.unknown_since ?? unknownSchedule.unknownSince;
      p.next_requery_at = unknownSchedule.nextRequeryAt;
    } else if (to !== PaymentStatus.Unknown) {
      p.next_requery_at = null;
    }
    p.updated_at = new Date();
    return p;
  }

  async insertStateChange(
    _client: unknown,
    data: {
      payment_id: string;
      from_status: PaymentStatus | null;
      to_status: PaymentStatus;
      reason: string | null;
    },
  ) {
    const change: PaymentStateChange = {
      id: `chg-${this.changes.length + 1}`,
      sequence: String(this.changes.length + 1),
      ...data,
      created_at: new Date(),
    };
    this.changes.push(change);
    return change;
  }

  async listStateChanges(paymentId: string) {
    return this.changes.filter((c) => c.payment_id === paymentId);
  }

  async getPayerForUpdate(userId: string) {
    return this.payers[userId] ?? null;
  }

  async sumToday(userId: string, _client: unknown, excludePaymentId: string) {
    return (
      this.payments
        .filter(
          (p) =>
            p.user_id === userId &&
            p.id !== excludePaymentId &&
            !['rejected', 'failed', 'refunded'].includes(p.status),
        )
        .reduce((sum, p) => sum + Math.round(Number(p.amount) * 100), 0) / 100
    ).toFixed(2);
  }
}

const fakeDb = {
  transaction: async <T>(work: (client: never) => Promise<T>): Promise<T> =>
    work(undefined as never),
};

describe('FR-17 agent payments and commission', () => {
  let feeRepo: InMemoryFeeRepo;
  let feeService: FeeService;
  let ledgerRepo: InMemoryLedgerRepo;
  let paymentsRepo: InMemoryPaymentsRepo;
  let walletRepo: InMemoryWalletRepo;

  beforeEach(async () => {
    cacheStore.clear();
    feeRepo = new InMemoryFeeRepo();
    feeService = new FeeService(feeRepo as never);
    ledgerRepo = new InMemoryLedgerRepo();
    paymentsRepo = new InMemoryPaymentsRepo();
    walletRepo = new InMemoryWalletRepo();

    await ledgerRepo.insertEntry(undefined, {
      wallet_id: 'wallet-agent',
      type: LedgerEntryType.TopUp,
      bucket: BalanceBucket.Available,
      amount: '1000.00',
      reference: 'topup:cash',
    });
    await ledgerRepo.insertEntry(undefined, {
      wallet_id: 'wallet-customer',
      type: LedgerEntryType.TopUp,
      bucket: BalanceBucket.Available,
      amount: '1000.00',
      reference: 'topup:card',
    });
  });

  function makeService(
    billerOutcome: 'completed' | 'failed' | 'unknown' = 'completed',
    statusOutcome: 'completed' | 'failed' | 'unknown' = 'unknown',
    customFeeCalc = createPaymentsFeeCalculator(feeService),
  ) {
    return new PaymentsService(
      paymentsRepo as never,
      walletRepo as never,
      ledgerRepo as never,
      fakeDb as never,
      customFeeCalc,
      async () => billerOutcome,
      async () => statusOutcome,
    );
  }

  const commissionEntries = () =>
    ledgerRepo.entries.filter((e) => e.type === LedgerEntryType.Commission);

  it('wires FeeService via createPaymentsFeeCalculator: agent gets 40% commission, customer gets 0.00', async () => {
    const calc = createPaymentsFeeCalculator(feeService);

    await expect(
      calc(
        {
          billerCode: 'TopUpNet',
          serviceCode: 'MOBILE_TOPUP',
          billReference: '01012345678',
          amount: '200.00',
        },
        agentUser,
      ),
    ).resolves.toEqual({ feeAmount: '3.00', commissionAmount: '1.20' });

    await expect(
      calc(
        {
          billerCode: 'TopUpNet',
          serviceCode: 'MOBILE_TOPUP',
          billReference: '01012345678',
          amount: '200.00',
        },
        customerUser,
      ),
    ).resolves.toEqual({ feeAmount: '3.00', commissionAmount: '0.00' });
  });

  it('credits percentage-fee commission to agent wallet on completion', async () => {
    const service = makeService('completed');
    const result = await service.createPayment(agentUser, 'fr17-pct-1', {
      billerCode: 'TOPUPNET',
      serviceCode: 'mobile_topup',
      billReference: '01012345678',
      amount: '200.00',
    });

    expect(result.status).toBe(PaymentStatus.Completed);
    expect(result.feeAmount).toBe('3.00');
    expect(result.commissionAmount).toBe('1.20');
    expect(result.agentId).toBe(agentUser.id);
    expect(result.totalAmount).toBe('203.00');
    // 1000.00 - 203.00 + 1.20 = 798.20
    expect(result.balance).toEqual({ available: '798.20', held: '0.00' });
    expect(commissionEntries()).toHaveLength(1);
    expect(commissionEntries()[0]).toMatchObject({
      wallet_id: 'wallet-agent',
      bucket: BalanceBucket.Available,
      amount: '1.20',
      reference: result.reference,
    });
  });

  it('writes no commission ledger entry during an active zero-fee promotion', async () => {
    const now = Date.now();
    feeRepo.promotions.push({
      id: 'promo-1',
      biller_code: 'ELECTROCO',
      service_type: 'electricity',
      start_at: new Date(now - 60_000),
      end_at: new Date(now + 60_000),
      is_active: true,
      created_at: new Date(),
      updated_at: new Date(),
    });

    const service = makeService('completed');
    const result = await service.createPayment(agentUser, 'fr17-promo-1', {
      billerCode: 'ELECTROCO',
      serviceCode: 'electricity',
      billReference: '123456',
      amount: '350.00',
    });

    expect(result.status).toBe(PaymentStatus.Completed);
    expect(result.feeAmount).toBe('0.00');
    expect(result.commissionAmount).toBe('0.00');
    expect(result.agentId).toBe(agentUser.id);
    expect(commissionEntries()).toHaveLength(0);
    expect(result.balance).toEqual({ available: '650.00', held: '0.00' });
  });

  it('credits no commission when agent payment is rejected by limits or insufficient funds', async () => {
    const service = makeService('completed');

    const belowMin = await service.createPayment(agentUser, 'fr17-rej-1', {
      billerCode: 'ELECTROCO',
      serviceCode: 'electricity',
      billReference: '123456',
      amount: '1.00',
    });
    expect(belowMin.status).toBe(PaymentStatus.Rejected);

    const tooExpensive = await service.createPayment(agentUser, 'fr17-rej-2', {
      billerCode: 'ELECTROCO',
      serviceCode: 'electricity',
      billReference: '123456',
      amount: '2000.00',
    });
    expect(tooExpensive.status).toBe(PaymentStatus.Rejected);
    expect(commissionEntries()).toHaveLength(0);
  });

  it('credits commission on Unknown re-query completion and credits nothing on Unknown -> failed', async () => {
    const completedLater = makeService('unknown', 'completed');
    const unknown1 = await completedLater.createPayment(agentUser, 'fr17-unk-ok', {
      billerCode: 'ELECTROCO',
      serviceCode: 'electricity',
      billReference: '1239999',
      amount: '100.00',
    });
    expect(unknown1.status).toBe(PaymentStatus.Unknown);
    expect(commissionEntries()).toHaveLength(0);

    const stored1 = paymentsRepo.payments.find((p) => p.reference === unknown1.reference);
    if (!stored1) throw new Error('missing payment');
    stored1.next_requery_at = new Date(Date.now() - 1_000);

    await completedLater.processDueUnknownRequeries();
    expect(stored1.status).toBe(PaymentStatus.Completed);
    expect(commissionEntries()).toHaveLength(1);
    expect(commissionEntries()[0]?.amount).toBe('1.00');

    const failedLater = makeService('unknown', 'failed');
    const unknown2 = await failedLater.createPayment(agentUser, 'fr17-unk-fail', {
      billerCode: 'ELECTROCO',
      serviceCode: 'electricity',
      billReference: '1239999',
      amount: '100.00',
    });
    await failedLater.resolveUnknown(supportUser, unknown2.reference, 'failed');
    const stored2 = paymentsRepo.payments.find((p) => p.reference === unknown2.reference);
    expect(stored2?.status).toBe(PaymentStatus.Refunded);
    expect(commissionEntries()).toHaveLength(1);
  });

  it('refuses a buggy calculator returning commission above the fee', async () => {
    const service = makeService('completed', 'unknown', () => ({
      feeAmount: '2.50',
      commissionAmount: '3.00',
    }));

    await expect(
      service.createPayment(agentUser, 'fr17-buggy-calc', {
        billerCode: 'ELECTROCO',
        serviceCode: 'electricity',
        billReference: '123456',
        amount: '100.00',
      }),
    ).rejects.toMatchObject({ statusCode: 500 });
    expect(paymentsRepo.payments).toHaveLength(0);
    expect(commissionEntries()).toHaveLength(0);
  });

  it('handles HTTP POST /payments and GET /payments/:reference for agents via createPaymentsRoutes', async () => {
    const auditRecord = jest.fn(async () => undefined);
    const service = new PaymentsService(
      paymentsRepo as never,
      walletRepo as never,
      ledgerRepo as never,
      fakeDb as never,
      createPaymentsFeeCalculator(feeService),
      async () => 'completed',
      async () => 'completed',
      undefined,
      { audit: { record: auditRecord } as never },
    );

    const app = express();
    app.use(express.json());
    app.use('/payments', createPaymentsRoutes(service));
    app.use(globalErrorHandler);

    const agentToken = signAccessToken(agentUser);
    const customerToken = signAccessToken(customerUser);

    const agentRes = await request(app)
      .post('/payments')
      .set('Authorization', `Bearer ${agentToken}`)
      .set('Idempotency-Key', 'http-fr17-agent-1')
      .send({
        billerCode: 'ELECTROCO',
        serviceCode: 'electricity',
        billReference: '123456',
        amount: '350.00',
      })
      .expect(201);

    expect(agentRes.body).toMatchObject({
      status: 'completed',
      amount: '350.00',
      feeAmount: '2.50',
      commissionAmount: '1.00',
      agentId: agentUser.id,
      totalAmount: '352.50',
    });

    const getRes = await request(app)
      .get(`/payments/${agentRes.body.reference}`)
      .set('Authorization', `Bearer ${agentToken}`)
      .expect(200);
    expect(getRes.body.commissionAmount).toBe('1.00');
    expect(getRes.body.agentId).toBe(agentUser.id);

    const customerRes = await request(app)
      .post('/payments')
      .set('Authorization', `Bearer ${customerToken}`)
      .set('Idempotency-Key', 'http-fr17-cust-1')
      .send({
        billerCode: 'ELECTROCO',
        serviceCode: 'electricity',
        billReference: '123456',
        amount: '350.00',
      })
      .expect(201);

    expect(customerRes.body).toMatchObject({
      status: 'completed',
      feeAmount: '2.50',
      commissionAmount: '0.00',
      agentId: null,
    });
  });
});
