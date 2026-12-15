
import {
  BalanceBucket,
  LedgerEntry,
  LedgerEntryType,
} from '../ledger/ledger.model';
import { Wallet } from '../wallet/wallet.model';
import {
  Payer,
  Payment,
  PaymentStateChange,
  PaymentStatus,
} from './payments.model';
import { loadPaymentConfig } from './payments.config';
import { PaymentsService } from './payments.service';

const owner = { id: 'user-1', role: 'customer' };
const otherOwner = { id: 'user-2', role: 'customer' };
const support = { id: 'support-1', role: 'support' };
const agent = { id: 'agent-1', role: 'agent' };

const lockOrder: string[] = [];

class FakeWalletRepo {
  wallets: Wallet[] = [
    {
      id: 'wallet-1',
      user_id: owner.id,
      created_at: new Date(),
      updated_at: new Date(),
    },
    {
      id: 'wallet-2',
      user_id: otherOwner.id,
      created_at: new Date(),
      updated_at: new Date(),
    },
    {
      id: 'wallet-agent',
      user_id: agent.id,
      created_at: new Date(),
      updated_at: new Date(),
    },
  ];

  async findByUserIdForUpdate(userId: string) {
    lockOrder.push('wallet');
    return this.wallets.find((wallet) => wallet.user_id === userId) ?? null;
  }
}

class FakeLedgerRepo {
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
      this.entries
        .filter(
          (entry) => entry.wallet_id === walletId && entry.bucket === bucket,
        )
        .reduce((total, entry) => total + Number(entry.amount), 0)
        .toFixed(2);

    return {
      available: sum(BalanceBucket.Available),
      held: sum(BalanceBucket.Held),
    };
  }
}

class FakePaymentsRepo {
  payments: Payment[] = [];
  failNextCreateWith23505 = false;
  changes: PaymentStateChange[] = [];
  payer: Payer = {
    id: owner.id,
    role: 'customer',
    verification_level: 'basic',
    status: 'active',
    blocked_until: null,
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
      id: `payment-${this.payments.length + 1}`,
      status: PaymentStatus.Initiated,
      failure_reason: null,
      unknown_since: null,
      requery_attempts: 0,
      next_requery_at: null,
      created_at: new Date(),
      updated_at: new Date(),
    };
    this.payments.push(payment);
    if (this.failNextCreateWith23505) {
      this.failNextCreateWith23505 = false;
      throw Object.assign(new Error('duplicate key'), { code: '23505' });
    }
    return payment;
  }

  async findByIdempotencyKey(userId: string, key: string) {
    return (
      this.payments.find(
        (payment) =>
          payment.user_id === userId && payment.idempotency_key === key,
      ) ?? null
    );
  }

  async findByReference(reference: string) {
    return (
      this.payments.find((payment) => payment.reference === reference) ?? null
    );
  }

  async findByReferenceForUpdate(reference: string) {
    lockOrder.push('payment');
    return this.findByReference(reference);
  }

  async findStuckPayments(stuckBefore: Date, limit: number) {
    return this.payments
      .filter(
        (payment) =>
          (payment.status === PaymentStatus.SentToBiller ||
            payment.status === PaymentStatus.FundsHeld) &&
          payment.updated_at <= stuckBefore,
      )
      .slice(0, limit);
  }

  async findDueUnknownRequeries(now: Date, limit: number) {
    return this.payments
      .filter(
        (payment) =>
          payment.status === PaymentStatus.Unknown &&
          payment.next_requery_at !== null &&
          payment.next_requery_at <= now,
      )
      .slice(0, limit);
  }

  async recordRequeryAttempt(
    _client: unknown,
    paymentId: string,
    attempts: number,
    nextRequeryAt: Date | null,
  ) {
    const payment = this.payments.find((item) => item.id === paymentId);
    if (!payment || payment.status !== PaymentStatus.Unknown) return null;
    payment.requery_attempts = attempts;
    payment.next_requery_at = nextRequeryAt;
    return payment;
  }

  async updateStatus(
    _client: unknown,
    paymentId: string,
    from: PaymentStatus,
    to: PaymentStatus,
    failureReason: string | null = null,
    unknownSchedule?: { unknownSince: Date; nextRequeryAt: Date | null },
  ) {
    const payment = this.payments.find((item) => item.id === paymentId);
    if (!payment || payment.status !== from) return null;
    payment.status = to;
    if (failureReason) payment.failure_reason = failureReason;
    if (unknownSchedule) {
      payment.unknown_since ??= unknownSchedule.unknownSince;
      payment.next_requery_at = unknownSchedule.nextRequeryAt;
    } else if (to !== PaymentStatus.Unknown) {
      payment.next_requery_at = null;
    }
    payment.updated_at = new Date();
    return payment;
  }

  async insertStateChange(
    _client: unknown,
    data: Omit<PaymentStateChange, 'id' | 'sequence' | 'created_at'>,
  ) {
    const change: PaymentStateChange = {
      ...data,
      id: `change-${this.changes.length + 1}`,
      sequence: String(this.changes.length + 1),
      created_at: new Date(),
    };
    this.changes.push(change);
    return change;
  }

  async listStateChanges(paymentId: string) {
    return this.changes
      .filter((change) => change.payment_id === paymentId)
      .sort((a, b) => Number(a.sequence) - Number(b.sequence));
  }

  async getPayerForUpdate(userId: string) {
    return { ...this.payer, id: userId };
  }

  async sumToday(userId: string, _client: unknown, excludePaymentId: string) {
    return this.payments
      .filter(
        (payment) =>
          payment.user_id === userId &&
          payment.id !== excludePaymentId &&
          !['rejected', 'failed', 'refunded'].includes(payment.status),
      )
      .reduce((total, payment) => total + Number(payment.amount), 0)
      .toFixed(2);
  }
}

class FakeDatabase {
  async transaction<T>(work: (client: never) => Promise<T>): Promise<T> {
    return work(undefined as never);
  }
}

describe('PaymentsService', () => {
  let ledgerRepo: FakeLedgerRepo;
  let paymentsRepo: FakePaymentsRepo;
  let service: PaymentsService;

  const pay = (billReference: string, amount = '200.00', key = 'key-1') =>
    service.createPayment(owner, key, {
      billerCode: 'electroco',
      serviceCode: 'electricity',
      billReference,
      amount,
    });

  beforeEach(async () => {
    ledgerRepo = new FakeLedgerRepo();
    paymentsRepo = new FakePaymentsRepo();
    service = new PaymentsService(
      paymentsRepo as never,
      new FakeWalletRepo() as never,
      ledgerRepo as never,
      new FakeDatabase() as never,
      () => '2.50',
    );

    lockOrder.length = 0;

    await ledgerRepo.insertEntry(undefined, {
      wallet_id: 'wallet-1',
      type: LedgerEntryType.TopUp,
      bucket: BalanceBucket.Available,
      amount: '500.00',
      reference: 'topup:card',
    });

    await ledgerRepo.insertEntry(undefined, {
      wallet_id: 'wallet-2',
      type: LedgerEntryType.TopUp,
      bucket: BalanceBucket.Available,
      amount: '500.00',
      reference: 'topup:card',
    });
  });

  it('completes: hold becomes a charge of amount + fee', async () => {
    const result = await pay('123456');

    expect(result.status).toBe(PaymentStatus.Completed);
    expect(result.totalAmount).toBe('202.50');
    expect(result.balance).toEqual({ available: '297.50', held: '0.00' });
  });

  it('splits a completed payment into charge = amount and fee = feeAmount', async () => {
    const result = await pay('123456');

    const entries = ledgerRepo.entries
      .filter((entry) => entry.reference === result.reference)
      .map((entry) => [entry.type, entry.bucket, entry.amount]);

    // Hold reserves the total (200.00 + 2.50); settling deducts that
    // same total exactly once, split by type so ledger sums by type
    // show the real fee instead of a 0.00 marker.
    expect(entries).toEqual([
      [LedgerEntryType.Hold, BalanceBucket.Available, '-202.50'],
      [LedgerEntryType.Hold, BalanceBucket.Held, '202.50'],
      [LedgerEntryType.Charge, BalanceBucket.Held, '-200.00'],
      [LedgerEntryType.Fee, BalanceBucket.Held, '-2.50'],
    ]);
    expect(result.balance).toEqual({ available: '297.50', held: '0.00' });
  });

  it('writes no fee entry when the fee is zero', async () => {
    service = new PaymentsService(
      paymentsRepo as never,
      new FakeWalletRepo() as never,
      ledgerRepo as never,
      new FakeDatabase() as never,
      () => '0.00',
    );

    const result = await pay('123456');

    const entries = ledgerRepo.entries
      .filter((entry) => entry.reference === result.reference)
      .map((entry) => [entry.type, entry.bucket, entry.amount]);

    expect(entries).toEqual([
      [LedgerEntryType.Hold, BalanceBucket.Available, '-200.00'],
      [LedgerEntryType.Hold, BalanceBucket.Held, '200.00'],
      [LedgerEntryType.Charge, BalanceBucket.Held, '-200.00'],
    ]);
    expect(result.balance).toEqual({ available: '300.00', held: '0.00' });
  });

  it('releases the full total and writes no charge/fee on refusal', async () => {
    const result = await pay('1230000');

    const entries = ledgerRepo.entries
      .filter((entry) => entry.reference === result.reference)
      .map((entry) => [entry.type, entry.bucket, entry.amount]);

    expect(entries).toEqual([
      [LedgerEntryType.Hold, BalanceBucket.Available, '-202.50'],
      [LedgerEntryType.Hold, BalanceBucket.Held, '202.50'],
      [LedgerEntryType.Release, BalanceBucket.Held, '-202.50'],
      [LedgerEntryType.Release, BalanceBucket.Available, '202.50'],
    ]);
    expect(result.balance).toEqual({ available: '500.00', held: '0.00' });
  });

  it('refuses at the biller: hold is released and payment is refunded', async () => {
    const result = await pay('1230000');

    expect(result.status).toBe(PaymentStatus.Refunded);
    expect(result.balance).toEqual({ available: '500.00', held: '0.00' });
  });

  it('no biller answer: unknown and the money stays held', async () => {
    const result = await pay('1239999');

    expect(result.status).toBe(PaymentStatus.Unknown);
    expect(result.balance).toEqual({ available: '297.50', held: '202.50' });
  });

  // FR-17 / brief 2.6: commission is 40% of the 2.50 fee = 1.00,
  // credited to the agent wallet only when the payment completes.
  const agentService = () =>
    new PaymentsService(
      paymentsRepo as never,
      new FakeWalletRepo() as never,
      ledgerRepo as never,
      new FakeDatabase() as never,
      () => ({ feeAmount: '2.50', commissionAmount: '1.00' }),
    );

  const payAsAgent = (billReference: string, key = 'agent-key-1') =>
    service.createPayment(agent, key, {
      billerCode: 'electroco',
      serviceCode: 'electricity',
      billReference,
      amount: '200.00',
    });

  const commissionEntries = () =>
    ledgerRepo.entries.filter(
      (entry) => entry.type === LedgerEntryType.Commission,
    );

  beforeEach(async () => {
    await ledgerRepo.insertEntry(undefined, {
      wallet_id: 'wallet-agent',
      type: LedgerEntryType.TopUp,
      bucket: BalanceBucket.Available,
      amount: '500.00',
      reference: 'topup:agent-cash',
    });
  });

  it('agent payment completes: commission credited to the agent wallet once', async () => {
    service = agentService();
    const result = await payAsAgent('123456');

    expect(result.status).toBe(PaymentStatus.Completed);
    expect(result.agentId).toBe(agent.id);
    expect(result.commissionAmount).toBe('1.00');
    expect(commissionEntries()).toHaveLength(1);
    expect(commissionEntries()[0]).toMatchObject({
      wallet_id: 'wallet-agent',
      bucket: BalanceBucket.Available,
      amount: '1.00',
      reference: result.reference,
    });
    // 500 top-up - 202.50 total + 1.00 commission.
    expect(result.balance).toEqual({ available: '298.50', held: '0.00' });

    // Idempotent replay credits nothing again.
    await payAsAgent('123456');
    expect(commissionEntries()).toHaveLength(1);
  });

  it('agent payment refused: no commission is credited', async () => {
    service = agentService();
    const result = await payAsAgent('1230000');

    expect(result.status).toBe(PaymentStatus.Refunded);
    expect(commissionEntries()).toHaveLength(0);
    expect(result.balance).toEqual({ available: '500.00', held: '0.00' });
  });

  it('agent payment unknown, then resolved completed: commission credited once', async () => {
    service = agentService();
    const unknown = await payAsAgent('1239999');
    expect(unknown.status).toBe(PaymentStatus.Unknown);
    expect(commissionEntries()).toHaveLength(0);

    const resolved = await service.resolveUnknown(
      support,
      unknown.reference,
      'completed',
    );
    expect(resolved.status).toBe(PaymentStatus.Completed);
    expect(commissionEntries()).toHaveLength(1);

    // Repeating the resolution moves no money again.
    await service.resolveUnknown(support, unknown.reference, 'completed');
    expect(commissionEntries()).toHaveLength(1);
  });

  it('customer payment earns no commission even if the calculator returns one', async () => {
    service = agentService();
    const result = await pay('123456');

    expect(result.status).toBe(PaymentStatus.Completed);
    expect(result.agentId).toBeNull();
    expect(result.commissionAmount).toBe('0.00');
    expect(commissionEntries()).toHaveLength(0);
  });

  it('does not execute the payment again during unknown recovery', async () => {
    let executionCalls = 0;
    let statusQueryCalls = 0;

    service = new PaymentsService(
      paymentsRepo as never,
      new FakeWalletRepo() as never,
      ledgerRepo as never,
      new FakeDatabase() as never,
      () => '2.50',
      async () => {
        executionCalls += 1;
        return 'unknown';
      },
      async () => {
        statusQueryCalls += 1;
        return 'unknown';
      },
    );

    await pay('1239999');

    const stored = paymentsRepo.payments[0];
    if (!stored) throw new Error('payment missing');

    stored.next_requery_at = new Date(Date.now() - 1_000);

    await service.runRecoverySweep();

    stored.next_requery_at = new Date(Date.now() - 1_000);

    await service.runRecoverySweep();

    expect(executionCalls).toBe(1);
    expect(statusQueryCalls).toBe(2);
    expect(stored.status).toBe(PaymentStatus.Unknown);
  });

  it('rejects when the available balance cannot cover the total', async () => {
    const result = await pay('123456', '600.00');

    expect(result.status).toBe(PaymentStatus.Rejected);
    expect(result.failureReason).toMatch(/Insufficient/);
    expect(result.balance).toEqual({ available: '500.00', held: '0.00' });
  });

  it('rejects an amount below the 5 EGP minimum', async () => {
    const result = await pay('123456', '4.00');

    expect(result.status).toBe(PaymentStatus.Rejected);
    expect(result.failureReason).toMatch(/minimum/);
  });

  it('same idempotency key returns the original payment, charged once', async () => {
    const first = await pay('123456');
    const second = await pay('123456');

    expect(second.reference).toBe(first.reference);
    expect(paymentsRepo.payments).toHaveLength(1);
    expect(second.balance).toEqual({ available: '297.50', held: '0.00' });
  });

  it('records the full state history in order', async () => {
    const result = await pay('123456');
    const details = await service.getPayment(owner, result.reference);

    expect(details.history.map((change) => change.toStatus)).toEqual([
      PaymentStatus.Initiated,
      PaymentStatus.FundsHeld,
      PaymentStatus.SentToBiller,
      PaymentStatus.Completed,
    ]);
  });

  it('executor failure becomes unknown and the money stays held', async () => {
    service = new PaymentsService(
      paymentsRepo as never,
      new FakeWalletRepo() as never,
      ledgerRepo as never,
      new FakeDatabase() as never,
      () => '2.50',
      async () => {
        throw new Error('executor unavailable');
      },
    );

    const result = await pay('123456');

    expect(result.status).toBe(PaymentStatus.Unknown);
    expect(result.balance).toEqual({ available: '297.50', held: '202.50' });
  });

  it('resolves an unknown payment once and ignores a repeat resolution', async () => {
    const unknown = await pay('1239999');

    const resolved = await service.resolveUnknown(
      support,
      unknown.reference,
      'failed',
    );

    const repeated = await service.resolveUnknown(
      support,
      unknown.reference,
      'failed',
    );

    expect(resolved.status).toBe(PaymentStatus.Refunded);
    expect(resolved.balance).toEqual({ available: '500.00', held: '0.00' });
    expect(repeated.status).toBe(PaymentStatus.Refunded);
    expect(repeated.balance).toEqual({ available: '500.00', held: '0.00' });
  });

  it('same idempotency key for two users creates two separate payments', async () => {
    const first = await pay('123456', '200.00', 'shared-key');

    const second = await service.createPayment(otherOwner, 'shared-key', {
      billerCode: 'electroco',
      serviceCode: 'electricity',
      billReference: '123456',
      amount: '200.00',
    });

    expect(second.reference).not.toBe(first.reference);
    expect(second.userId).toBe(otherOwner.id);
    expect(paymentsRepo.payments).toHaveLength(2);
  });

  it('same idempotency key with a different body is a 409, not the old payment', async () => {
    await pay('123456', '200.00', 'key-body');

    await expect(pay('123456', '100.00', 'key-body')).rejects.toMatchObject({
      statusCode: 409,
    });

    expect(paymentsRepo.payments).toHaveLength(1);
  });

  it('an overlong idempotency key is a 400, never a 500', async () => {
    await expect(
      pay('123456', '200.00', 'k'.repeat(129)),
    ).rejects.toMatchObject({
      statusCode: 400,
    });
  });

  it('a 23505 insert race returns the winning payment instead of a 500', async () => {
    paymentsRepo.failNextCreateWith23505 = true;

    const result = await pay('123456', '200.00', 'key-race');

    expect(result.reference).toBe(paymentsRepo.payments[0]?.reference);
    expect(paymentsRepo.payments).toHaveLength(1);
  });

  it('a hanging biller call times out into unknown with money held', async () => {
    service = new PaymentsService(
      paymentsRepo as never,
      new FakeWalletRepo() as never,
      ledgerRepo as never,
      new FakeDatabase() as never,
      () => '2.50',
      () => new Promise<never>(() => undefined),
      async () => 'unknown',
      { ...loadPaymentConfig({}), billerTimeoutMs: 10 },
    );

    const result = await pay('123456');

    expect(result.status).toBe(PaymentStatus.Unknown);
    expect(result.balance).toEqual({ available: '297.50', held: '202.50' });

    const stored = paymentsRepo.payments[0];
    expect(stored?.unknown_since).not.toBeNull();
    expect(stored?.next_requery_at).not.toBeNull();
  });

  it('recovery sweep moves a stuck sent_to_biller payment to unknown', async () => {
    const unknown = await pay('1239999');

    const stored = paymentsRepo.payments[0];
    if (!stored) throw new Error('payment missing');

    stored.status = PaymentStatus.SentToBiller;
    stored.unknown_since = null;
    stored.next_requery_at = null;
    stored.updated_at = new Date(Date.now() - 10 * 60_000);

    const recovered = await service.recoverStuckPayments();

    expect(recovered).toBe(1);
    expect(stored.status).toBe(PaymentStatus.Unknown);
    expect(stored.next_requery_at).not.toBeNull();

    const details = await service.getPayment(owner, unknown.reference);
    expect(details.balance).toEqual({ available: '297.50', held: '202.50' });
  });

  it('resolveUnknown needs support/admin and accepts stuck sent_to_biller', async () => {
    const unknown = await pay('1239999');

    await expect(
      service.resolveUnknown(owner, unknown.reference, 'failed'),
    ).rejects.toMatchObject({ statusCode: 403 });

    const stored = paymentsRepo.payments[0];
    if (!stored) throw new Error('payment missing');

    stored.status = PaymentStatus.SentToBiller;

    const resolved = await service.resolveUnknown(
      support,
      unknown.reference,
      'failed',
    );

    expect(resolved.status).toBe(PaymentStatus.Refunded);
    expect(resolved.balance).toEqual({ available: '500.00', held: '0.00' });
  });

  it('locks wallet before payment when resolving (no deadlock order)', async () => {
    const unknown = await pay('1239999');

    lockOrder.length = 0;

    await service.resolveUnknown(support, unknown.reference, 'completed');

    expect(lockOrder).toEqual(['wallet', 'payment']);
  });

  it('due unknown re-query settles when the biller finally answers', async () => {
    service = new PaymentsService(
      paymentsRepo as never,
      new FakeWalletRepo() as never,
      ledgerRepo as never,
      new FakeDatabase() as never,
      () => '2.50',
      async () => 'unknown',
      async () => 'completed',
    );

    await pay('123456');

    const stored = paymentsRepo.payments[0];
    if (!stored) throw new Error('payment missing');

    stored.next_requery_at = new Date(Date.now() - 1_000);

    const processed = await service.processDueUnknownRequeries();

    expect(processed).toBe(1);
    expect(stored.status).toBe(PaymentStatus.Completed);
    expect(stored.next_requery_at).toBeNull();
  });

  it('retries a failed status query without executing the payment again', async () => {
    let executionCalls = 0;
    let statusQueryCalls = 0;

    service = new PaymentsService(
      paymentsRepo as never,
      new FakeWalletRepo() as never,
      ledgerRepo as never,
      new FakeDatabase() as never,
      () => '2.50',
      async () => {
        executionCalls++;
        return 'unknown';
      },
      async () => {
        statusQueryCalls++;

        if (statusQueryCalls === 1) {
          throw new Error('Temporary network error');
        }

        return 'completed';
      },
    );

    await pay('123456');

    const stored = paymentsRepo.payments[0];
    if (!stored) throw new Error('payment missing');

    stored.next_requery_at = new Date(Date.now() - 1_000);

    const processed = await service.processDueUnknownRequeries();

    expect(processed).toBe(1);
    expect(executionCalls).toBe(1);
    expect(statusQueryCalls).toBe(2);
    expect(stored.status).toBe(PaymentStatus.Completed);
  });

  it('unknown re-query with no answer schedules the next 1/5/15 delay', async () => {
    const unknown = await pay('1239999');

    const stored = paymentsRepo.payments[0];
    if (!stored?.unknown_since) throw new Error('payment missing');

    stored.next_requery_at = new Date(Date.now() - 1_000);

    await service.processDueUnknownRequeries();

    expect(stored.status).toBe(PaymentStatus.Unknown);
    expect(stored.requery_attempts).toBe(1);
    expect(stored.next_requery_at?.getTime()).toBe(
      stored.unknown_since.getTime() + 5 * 60_000,
    );
    expect(unknown.status).toBe(PaymentStatus.Unknown);
  });

  it('limits and timeout come from configuration (NFR-9)', () => {
    const config = loadPaymentConfig({
      PAYMENT_MIN_AMOUNT: '10.00',
      PAYMENT_BASIC_DAILY_LIMIT: '1000.00',
      BILLER_TIMEOUT_MS: '3000',
      PAYMENT_UNKNOWN_REQUERY_DELAYS_MINUTES: '1,5,15',
      PAYMENT_STATUS_RETRY_ATTEMPTS: '5',
      PAYMENT_STATUS_RETRY_DELAY_MS: '200',
      PAYMENT_STATUS_RETRYABLE_ERROR_CODES: 'ECONNRESET,ETIMEDOUT',
    } as NodeJS.ProcessEnv);

    expect(config.minAmount).toBe('10.00');
    expect(config.basicDailyLimit).toBe('1000.00');
    expect(config.billerTimeoutMs).toBe(3000);
    expect(config.unknownRequeryDelaysMinutes).toEqual([1, 5, 15]);
    expect(config.statusRetryAttempts).toBe(5);
    expect(config.statusRetryDelayMs).toBe(200);
    expect(config.statusRetryableErrorCodes).toEqual([
      'ECONNRESET',
      'ETIMEDOUT',
    ]);
  });
});


