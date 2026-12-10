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
import { PaymentsService } from './payments.service';

const owner = { id: 'user-1', role: 'customer' };

class FakeWalletRepo {
  wallet: Wallet = {
    id: 'wallet-1',
    user_id: owner.id,
    created_at: new Date(),
    updated_at: new Date(),
  };

  async findByUserIdForUpdate(userId: string) {
    return this.wallet.user_id === userId ? this.wallet : null;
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
  changes: PaymentStateChange[] = [];
  payer: Payer = {
    id: owner.id,
    role: 'customer',
    verification_level: 'basic',
    status: 'active',
    blocked_until: null,
  };

  async create(_client: unknown, data: Omit<Payment, 'id' | 'status' | 'failure_reason' | 'created_at' | 'updated_at'>) {
    const payment: Payment = {
      ...data,
      id: `payment-${this.payments.length + 1}`,
      status: PaymentStatus.Initiated,
      failure_reason: null,
      created_at: new Date(),
      updated_at: new Date(),
    };
    this.payments.push(payment);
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
      this.payments.find((payment) => payment.reference === reference) ??
      null
    );
  }

  async findByReferenceForUpdate(reference: string) {
    return this.findByReference(reference);
  }

  async updateStatus(
    _client: unknown,
    paymentId: string,
    from: PaymentStatus,
    to: PaymentStatus,
    failureReason: string | null = null,
  ) {
    const payment = this.payments.find((item) => item.id === paymentId);
    if (!payment || payment.status !== from) return null;
    payment.status = to;
    if (failureReason) payment.failure_reason = failureReason;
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

  async getPayerForUpdate() {
    return this.payer;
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

    // Start with 500.00 available, like a wallet top-up.
    await ledgerRepo.insertEntry(undefined, {
      wallet_id: 'wallet-1',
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
    const resolved = await service.resolveUnknown(unknown.reference, 'failed');
    const repeated = await service.resolveUnknown(unknown.reference, 'failed');

    expect(resolved.status).toBe(PaymentStatus.Refunded);
    expect(resolved.balance).toEqual({ available: '500.00', held: '0.00' });
    expect(repeated.status).toBe(PaymentStatus.Refunded);
    expect(repeated.balance).toEqual({ available: '500.00', held: '0.00' });
  });
});
