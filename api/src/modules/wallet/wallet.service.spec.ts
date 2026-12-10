import {
  BalanceBucket,
  LedgerEntry,
  LedgerEntryType,
} from '../ledger/ledger.model';
import { LedgerService } from '../ledger/ledger.service';
import { TopUpMethod, Wallet } from './wallet.model';
import { WalletService } from './wallet.service';

const owner = { id: 'user-1', role: 'customer' };
const otherUser = { id: 'user-2', role: 'customer' };
const admin = { id: 'admin-1', role: 'admin' };

class FakeWalletRepo {
  wallet: Wallet | null = {
    id: 'wallet-1',
    user_id: owner.id,
    created_at: new Date(),
    updated_at: new Date(),
  };

  async findByUserId(userId: string) {
    return this.wallet?.user_id === userId ? this.wallet : null;
  }

  async findByUserIdForUpdate(userId: string) {
    return this.findByUserId(userId);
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

  async listHistory(walletId: string, limit: number, offset: number) {
    return this.entries
      .filter((entry) => entry.wallet_id === walletId)
      .slice(offset, offset + limit);
  }
}

class FakeDatabase {
  async transaction<T>(work: (client: never) => Promise<T>): Promise<T> {
    return work(undefined as never);
  }
}

describe('WalletService and LedgerService', () => {
  let walletRepo: FakeWalletRepo;
  let ledgerRepo: FakeLedgerRepo;
  let walletService: WalletService;
  let ledgerService: LedgerService;

  beforeEach(() => {
    walletRepo = new FakeWalletRepo();
    ledgerRepo = new FakeLedgerRepo();
    walletService = new WalletService(
      walletRepo as never,
      ledgerRepo as never,
      new FakeDatabase() as never,
    );
    ledgerService = new LedgerService(
      walletRepo as never,
      ledgerRepo as never,
    );
  });

  it('tops up the available balance through a ledger entry', async () => {
    const result = await walletService.topUp(owner, owner.id, {
      amount: '500.00',
      method: TopUpMethod.Card,
    });

    expect(result.balance).toEqual({ available: '500.00', held: '0.00' });
    expect(ledgerRepo.entries).toHaveLength(1);
    expect(ledgerRepo.entries[0]).toMatchObject({
      type: LedgerEntryType.TopUp,
      bucket: BalanceBucket.Available,
      amount: '500.00',
      reference: 'topup:card',
    });
  });

  it('rejects topping up another user wallet', async () => {
    await expect(
      walletService.topUp(otherUser, owner.id, {
        amount: '500.00',
        method: TopUpMethod.Card,
      }),
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(ledgerRepo.entries).toEqual([]);
  });

  it('returns 404 when the wallet does not exist', async () => {
    walletRepo.wallet = null;

    await expect(
      walletService.topUp(owner, owner.id, {
        amount: '500.00',
        method: TopUpMethod.AgentCash,
      }),
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  it('lets the owner and admin read balance and history', async () => {
    await walletService.topUp(owner, owner.id, {
      amount: '500.00',
      method: TopUpMethod.Card,
    });

    await expect(ledgerService.getBalance(owner, owner.id)).resolves.toMatchObject({
      balance: { available: '500.00', held: '0.00' },
    });
    await expect(
      ledgerService.getHistory(admin, owner.id, { limit: 100, offset: 0 }),
    ).resolves.toHaveLength(1);
  });

  it('rejects another customer reading the wallet', async () => {
    await expect(
      ledgerService.getBalance(otherUser, owner.id),
    ).rejects.toMatchObject({ statusCode: 403 });
  });
});
