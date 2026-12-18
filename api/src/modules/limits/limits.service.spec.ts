import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { signAccessToken } from '../../lib/auth/jwt';
import { globalErrorHandler } from '../../lib/error/error.handler';
import { discoverMigrationFiles } from '../../lib/migrations/migration-runner';
import { AuditAction } from '../audit/audit.model';
import { BalanceBucket, LedgerEntry, LedgerEntryType } from '../ledger/ledger.model';
import {
  Payer,
  Payment,
  PaymentStateChange,
  PaymentStatus,
} from '../payments/payments.model';
import { PaymentsService } from '../payments/payments.service';
import { Wallet } from '../wallet/wallet.model';
import { UpdateLimitsDTO } from './limits.dto';
import { TransactionLimitsRow } from './limits.model';
import { LimitsRepository, UpsertLimitsRecord } from './limits.repo';
import { createLimitsRoutes } from './limits.routes';
import { LimitsService } from './limits.service';

const admin = { id: '00000000-0000-4000-8000-000000000001', role: 'admin' };
const customer = { id: '00000000-0000-4000-8000-000000000002', role: 'customer' };

class FakeAudit {
  entries: Array<Record<string, unknown>> = [];

  async record(_client: unknown, entry: Record<string, unknown>) {
    this.entries.push(entry);
  }
}

class FakeLimitsRepo {
  row: TransactionLimitsRow | null = {
    id: 'global',
    min_amount: '5.00',
    max_amount: '10000.00',
    basic_daily_limit: '5000.00',
    verified_daily_limit: '30000.00',
    updated_at: new Date('2026-12-01T00:00:00.000Z'),
  };

  async findGlobal() {
    return this.row ? { ...this.row } : null;
  }

  async findGlobalForUpdate() {
    return this.row ? { ...this.row } : null;
  }

  async upsertGlobal(data: UpsertLimitsRecord) {
    this.row = {
      id: 'global',
      ...data,
      updated_at: new Date('2026-12-18T12:00:00.000Z'),
    };
    return { ...this.row };
  }
}

const fakeDatabase = {
  transaction: async <T>(work: (client: never) => Promise<T>): Promise<T> =>
    work(undefined as never),
};

describe('FR-24 LimitsService, LimitsRepository & LimitsRoutes', () => {
  let repo: FakeLimitsRepo;
  let audit: FakeAudit;
  let service: LimitsService;

  beforeEach(() => {
    repo = new FakeLimitsRepo();
    audit = new FakeAudit();
    service = new LimitsService(
      repo as never,
      fakeDatabase as never,
      audit as never,
    );
  });

  it('returns active limits from repository and falls back to defaults when empty', async () => {
    const active = await service.getLimits();
    expect(active).toMatchObject({
      minAmount: '5.00',
      maxAmount: '10000.00',
      basicDailyLimit: '5000.00',
      verifiedDailyLimit: '30000.00',
    });

    repo.row = null;
    const fallback = await service.getLimits();
    expect(fallback).toMatchObject({
      minAmount: '5.00',
      maxAmount: '10000.00',
      basicDailyLimit: '5000.00',
      verifiedDailyLimit: '30000.00',
    });
  });

  it('updates limits partially, normalizes decimals, and writes an audit record with before/after', async () => {
    const updated = await service.updateLimits(admin, {
      minAmount: '15',
      basicDailyLimit: '2500.5',
    });

    expect(updated).toMatchObject({
      minAmount: '15.00',
      maxAmount: '10000.00',
      basicDailyLimit: '2500.50',
      verifiedDailyLimit: '30000.00',
    });

    expect(audit.entries).toEqual([
      expect.objectContaining({
        actorId: admin.id,
        actorRole: admin.role,
        action: AuditAction.LimitsUpdated,
        entityType: 'transaction_limits',
        entityReference: 'global',
        amount: null,
        reason: null,
        metadata: {
          before: {
            minAmount: '5.00',
            maxAmount: '10000.00',
            basicDailyLimit: '5000.00',
            verifiedDailyLimit: '30000.00',
          },
          after: {
            minAmount: '15.00',
            maxAmount: '10000.00',
            basicDailyLimit: '2500.50',
            verifiedDailyLimit: '30000.00',
          },
        },
      }),
    ]);
  });

  it('rejects invalid or inverted limit updates with 422 and preserves old values', async () => {
    await expect(
      service.updateLimits(admin, { minAmount: '20000.00' }),
    ).rejects.toMatchObject({ statusCode: 422 });

    await expect(
      service.updateLimits(admin, { basicDailyLimit: '40000.00' }),
    ).rejects.toMatchObject({ statusCode: 422 });

    await expect(
      service.updateLimits(admin, { minAmount: '0.00' }),
    ).rejects.toMatchObject({ statusCode: 422 });

    await expect(
      service.updateLimits(admin, { maxAmount: 'abc' }),
    ).rejects.toMatchObject({ statusCode: 422 });

    await expect(service.updateLimits(admin, {})).rejects.toMatchObject({
      statusCode: 422,
    });

    expect(audit.entries).toHaveLength(0);
    expect(await service.getLimits()).toMatchObject({
      minAmount: '5.00',
      maxAmount: '10000.00',
      basicDailyLimit: '5000.00',
      verifiedDailyLimit: '30000.00',
    });
  });

  it('fails closed when updateLimits is called without audit wiring', async () => {
    const readOnly = new LimitsService(repo as never);
    await expect(
      readOnly.updateLimits(admin, { minAmount: '10.00' }),
    ).rejects.toMatchObject({ statusCode: 500 });
  });

  it('validates UpdateLimitsDTO cleanly', () => {
    expect(UpdateLimitsDTO.safeParse({}).success).toBe(false);
    expect(UpdateLimitsDTO.safeParse({ minAmount: '0.00' }).success).toBe(false);
    expect(UpdateLimitsDTO.safeParse({ minAmount: '-1.00' }).success).toBe(false);
    expect(UpdateLimitsDTO.safeParse({ maxAmount: '10.123' }).success).toBe(false);
    expect(
      UpdateLimitsDTO.safeParse({
        minAmount: '10.00',
        verifiedDailyLimit: '50000.00',
      }).success,
    ).toBe(true);
  });

  it('executes expected SQL in LimitsRepository', async () => {
    const row: TransactionLimitsRow = {
      id: 'global',
      min_amount: '10.00',
      max_amount: '15000.00',
      basic_daily_limit: '4000.00',
      verified_daily_limit: '35000.00',
      updated_at: new Date(),
    };
    const query = jest.fn(async () => ({ rows: [row] }));
    const repository = new LimitsRepository({ query } as never);

    expect(await repository.findGlobal()).toEqual(row);
    expect(query.mock.calls[0]?.[0]).toContain("WHERE id = 'global'");

    const clientQuery = jest.fn(async () => ({ rows: [row] }));
    expect(
      await repository.findGlobalForUpdate({ query: clientQuery } as never),
    ).toEqual(row);
    expect(clientQuery.mock.calls[0]?.[0]).toContain('FOR UPDATE');

    expect(
      await repository.upsertGlobal({
        min_amount: '10.00',
        max_amount: '15000.00',
        basic_daily_limit: '4000.00',
        verified_daily_limit: '35000.00',
      }),
    ).toEqual(row);
    expect(query.mock.calls[1]?.[0]).toContain('ON CONFLICT (id) DO UPDATE');
  });

  it('enforces auth and admin role on GET /limits and PATCH /limits', async () => {
    const app = express();
    app.use(express.json());
    app.use('/limits', createLimitsRoutes(service));
    app.use(globalErrorHandler);

    await request(app).get('/limits').expect(401);
    await request(app)
      .patch('/limits')
      .send({ minAmount: '10.00' })
      .expect(401);

    const customerToken = signAccessToken(customer);
    const adminToken = signAccessToken(admin);

    const getRes = await request(app)
      .get('/limits')
      .set('Authorization', `Bearer ${customerToken}`)
      .expect(200);
    expect(getRes.body).toMatchObject({
      minAmount: '5.00',
      maxAmount: '10000.00',
    });

    for (const role of ['customer', 'agent', 'support']) {
      await request(app)
        .patch('/limits')
        .set('Authorization', `Bearer ${signAccessToken({ id: customer.id, role })}`)
        .send({ minAmount: '10.00' })
        .expect(403);
    }

    const patchRes = await request(app)
      .patch('/limits')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        minAmount: '25.00',
        maxAmount: '8000.00',
        basicDailyLimit: '4000.00',
        verifiedDailyLimit: '40000.00',
      })
      .expect(200);

    expect(patchRes.body).toMatchObject({
      minAmount: '25.00',
      maxAmount: '8000.00',
      basicDailyLimit: '4000.00',
      verifiedDailyLimit: '40000.00',
    });

    await request(app)
      .patch('/limits')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ minAmount: '9000.00' })
      .expect(422);

    const afterInvalid = await request(app)
      .get('/limits')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(afterInvalid.body.minAmount).toBe('25.00');
  });

  it('applies admin-updated limits to subsequent PaymentsService transactions immediately without redeploying', async () => {
    const entries: LedgerEntry[] = [];
    const payments: Payment[] = [];
    const changes: PaymentStateChange[] = [];
    const wallets: Wallet[] = [
      {
        id: 'w-basic',
        user_id: customer.id,
        created_at: new Date(),
        updated_at: new Date(),
      },
      {
        id: 'w-verified',
        user_id: 'verified-1',
        created_at: new Date(),
        updated_at: new Date(),
      },
    ];
    const payers: Record<string, Payer> = {
      [customer.id]: {
        id: customer.id,
        role: 'customer',
        verification_level: 'basic',
        status: 'active',
        blocked_until: null,
      },
      'verified-1': {
        id: 'verified-1',
        role: 'customer',
        verification_level: 'verified',
        status: 'active',
        blocked_until: null,
      },
    };

    const walletRepo = {
      findByUserIdForUpdate: async (userId: string) =>
        wallets.find((w) => w.user_id === userId) ?? null,
    };
    const ledgerRepo = {
      insertEntry: async (
        _c: unknown,
        data: {
          wallet_id: string;
          type: LedgerEntryType;
          bucket: BalanceBucket;
          amount: string;
          reference: string | null;
        },
      ) => {
        const entry = {
          id: `e-${entries.length + 1}`,
          ...data,
          created_at: new Date(),
        };
        entries.push(entry);
        return entry;
      },
      getBalance: async (walletId: string) => {
        const sum = (bucket: BalanceBucket) =>
          (
            entries
              .filter((e) => e.wallet_id === walletId && e.bucket === bucket)
              .reduce((acc, e) => acc + Math.round(Number(e.amount) * 100), 0) /
            100
          ).toFixed(2);
        return {
          available: sum(BalanceBucket.Available),
          held: sum(BalanceBucket.Held),
        };
      },
    };
    const paymentsRepo = {
      create: async (
        _c: unknown,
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
      ) => {
        const p: Payment = {
          ...data,
          id: `p-${payments.length + 1}`,
          status: PaymentStatus.Initiated,
          failure_reason: null,
          unknown_since: null,
          requery_attempts: 0,
          next_requery_at: null,
          created_at: new Date(),
          updated_at: new Date(),
        };
        payments.push(p);
        return p;
      },
      findByIdempotencyKey: async (userId: string, key: string) =>
        payments.find(
          (p) => p.user_id === userId && p.idempotency_key === key,
        ) ?? null,
      findByReference: async (reference: string) =>
        payments.find((p) => p.reference === reference) ?? null,
      findByReferenceForUpdate: async (reference: string) =>
        payments.find((p) => p.reference === reference) ?? null,
      updateStatus: async (
        _c: unknown,
        id: string,
        from: PaymentStatus,
        to: PaymentStatus,
        failureReason: string | null = null,
      ) => {
        const p = payments.find((row) => row.id === id && row.status === from);
        if (!p) return null;
        p.status = to;
        if (failureReason !== null) p.failure_reason = failureReason;
        p.updated_at = new Date();
        return p;
      },
      insertStateChange: async (
        _c: unknown,
        data: {
          payment_id: string;
          from_status: PaymentStatus | null;
          to_status: PaymentStatus;
          reason: string | null;
        },
      ) => {
        const chg: PaymentStateChange = {
          id: `c-${changes.length + 1}`,
          sequence: String(changes.length + 1),
          ...data,
          created_at: new Date(),
        };
        changes.push(chg);
        return chg;
      },
      getPayerForUpdate: async (userId: string) => payers[userId] ?? null,
      sumToday: async (userId: string, _c: unknown, excludeId: string) =>
        (
          payments
            .filter(
              (p) =>
                p.user_id === userId &&
                p.id !== excludeId &&
                !['rejected', 'failed', 'refunded'].includes(p.status),
            )
            .reduce((sum, p) => sum + Math.round(Number(p.amount) * 100), 0) /
          100
        ).toFixed(2),
    };

    await ledgerRepo.insertEntry(undefined, {
      wallet_id: 'w-basic',
      type: LedgerEntryType.TopUp,
      bucket: BalanceBucket.Available,
      amount: '5000.00',
      reference: 'topup:card',
    });
    await ledgerRepo.insertEntry(undefined, {
      wallet_id: 'w-verified',
      type: LedgerEntryType.TopUp,
      bucket: BalanceBucket.Available,
      amount: '50000.00',
      reference: 'topup:card',
    });

    const paymentsService = new PaymentsService(
      paymentsRepo as never,
      walletRepo as never,
      ledgerRepo as never,
      fakeDatabase as never,
      () => '2.50',
      async () => 'completed',
      async () => 'completed',
      undefined,
      {
        getLimits: (executor) => service.getLimits(executor),
      },
    );

    // Before admin change: 10.00 succeeds because default minAmount is 5.00.
    const first = await paymentsService.createPayment(customer, 'lim-1', {
      billerCode: 'electroco',
      serviceCode: 'electricity',
      billReference: '123456',
      amount: '10.00',
    });
    expect(first.status).toBe(PaymentStatus.Completed);

    // Admin tightens limits dynamically: minAmount=20.00, maxAmount=500.00,
    // basicDailyLimit=100.00, verifiedDailyLimit=1000.00.
    await service.updateLimits(admin, {
      minAmount: '20.00',
      maxAmount: '500.00',
      basicDailyLimit: '100.00',
      verifiedDailyLimit: '1000.00',
    });

    // Now 10.00 is rejected against the new minimum 20.00.
    const belowNewMin = await paymentsService.createPayment(customer, 'lim-2', {
      billerCode: 'electroco',
      serviceCode: 'electricity',
      billReference: '123456',
      amount: '10.00',
    });
    expect(belowNewMin.status).toBe(PaymentStatus.Rejected);
    expect(belowNewMin.failureReason).toBe(
      'Amount is below the minimum of 20.00 EGP',
    );

    // Basic customer: 10.00 already paid today + 95.00 = 105.00 > new basicDailyLimit 100.00.
    const overNewBasicDaily = await paymentsService.createPayment(
      customer,
      'lim-3',
      {
        billerCode: 'electroco',
        serviceCode: 'electricity',
        billReference: '123456',
        amount: '95.00',
      },
    );
    expect(overNewBasicDaily.status).toBe(PaymentStatus.Rejected);
    expect(overNewBasicDaily.failureReason).toBe(
      'Daily limit of 100.00 EGP would be exceeded',
    );

    // Verified customer: 600.00 exceeds new maxAmount 500.00.
    const overNewMax = await paymentsService.createPayment(
      { id: 'verified-1', role: 'customer' },
      'lim-4',
      {
        billerCode: 'electroco',
        serviceCode: 'electricity',
        billReference: '123456',
        amount: '600.00',
      },
    );
    expect(overNewMax.status).toBe(PaymentStatus.Rejected);
    expect(overNewMax.failureReason).toBe(
      'Amount is above the maximum of 500.00 EGP',
    );
  });

  it('discovers 013_transaction_limits.sql automatically in migration order', async () => {
    const discovered = await discoverMigrationFiles();
    const names = discovered.migrations.map((m) => m.name);
    expect(names).toContain('013_transaction_limits.sql');
    expect(names.indexOf('013_transaction_limits.sql')).toBeGreaterThan(
      names.indexOf('012_reconciliation_processed_events.sql'),
    );
  });
});
