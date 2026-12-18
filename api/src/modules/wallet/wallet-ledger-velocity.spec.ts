import { AuditService } from '../audit/audit.service';
import { VelocityService } from '../fraud/velocity.service';
import { LedgerService } from './../../modules/ledger/ledger.service';
import { WalletService } from './wallet.service';

const owner = { id: 'user-1', role: 'customer' } as never;
const other = { id: 'user-2', role: 'customer' } as never;
const admin = { id: 'admin-1', role: 'admin' } as never;

describe('WalletService.topUp', () => {
  function make() {
    const walletRepo = {
      findByUserIdForUpdate: jest.fn().mockResolvedValue({ id: 'wallet-1', user_id: 'user-1' }),
    };
    const ledgerRepo = {
      insertEntry: jest.fn().mockResolvedValue(undefined),
      getBalance: jest.fn().mockResolvedValue({ available: '150.00', held: '0.00' }),
    };
    const client = {};
    const database = {
      transaction: jest.fn(async (fn: (c: unknown) => Promise<unknown>) => fn(client)),
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const service = new WalletService(
      walletRepo as never, ledgerRepo as never, database as never, audit as never,
    );
    return { service, walletRepo, ledgerRepo, audit };
  }

  it('credits the available bucket and audits in the same transaction', async () => {
    const { service, ledgerRepo, audit } = make();
    const res = await service.topUp(owner, 'user-1', { amount: '50.00', method: 'card' } as never);
    expect(res).toMatchObject({ walletId: 'wallet-1', amount: '50.00', balance: { available: '150.00' } });
    expect(ledgerRepo.insertEntry).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ type: 'topup', bucket: 'available', amount: '50.00', reference: 'topup:card' }),
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ action: 'wallet.topup', amount: '50.00' }),
    );
  });

  it("403s topping up someone else's wallet", async () => {
    const { service } = make();
    await expect(
      service.topUp(other, 'user-1', { amount: '50.00', method: 'card' } as never),
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it('404s when the wallet does not exist', async () => {
    const { service, walletRepo } = make();
    walletRepo.findByUserIdForUpdate.mockResolvedValue(null);
    await expect(
      service.topUp(owner, 'user-1', { amount: '50.00', method: 'card' } as never),
    ).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('LedgerService', () => {
  function make() {
    const walletRepo = {
      findByUserId: jest.fn().mockResolvedValue({ id: 'wallet-1', user_id: 'user-1' }),
    };
    const ledgerRepo = {
      getBalance: jest.fn().mockResolvedValue({ available: '90.00', held: '10.00' }),
      listHistory: jest.fn().mockResolvedValue([
        {
          id: 'e1', wallet_id: 'wallet-1', type: 'hold', bucket: 'held',
          amount: '-10.00', reference: 'pay-1', created_at: new Date(),
        },
      ]),
    };
    return {
      service: new LedgerService(walletRepo as never, ledgerRepo as never),
      walletRepo,
      ledgerRepo,
    };
  }

  it('owner and admin can read balance and history', async () => {
    const { service, ledgerRepo } = make();
    await expect(service.getBalance(owner, 'user-1')).resolves.toMatchObject({
      walletId: 'wallet-1', balance: { available: '90.00', held: '10.00' },
    });
    await expect(service.getBalance(admin, 'user-1')).resolves.toBeTruthy();
    const history = await service.getHistory(owner, 'user-1', { limit: 5, offset: 0 } as never);
    expect(history[0]).toMatchObject({ walletId: 'wallet-1', type: 'hold', amount: '-10.00' });
    expect(ledgerRepo.listHistory).toHaveBeenCalledWith('wallet-1', 5, 0);
  });

  it("403s reading someone else's wallet", async () => {
    const { service } = make();
    await expect(service.getBalance(other, 'user-1')).rejects.toMatchObject({ statusCode: 403 });
    await expect(
      service.getHistory(other, 'user-1', { limit: 5, offset: 0 } as never),
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it('404s when the wallet does not exist', async () => {
    const { service, walletRepo } = make();
    walletRepo.findByUserId.mockResolvedValue(null);
    await expect(service.getBalance(owner, 'user-1')).rejects.toMatchObject({ statusCode: 404 });
  });
});

describe('VelocityService (FR-19)', () => {
  const config = { maxPayments: 5, windowSeconds: 60, blockMinutes: 10 };
  const now = new Date('2026-12-18T12:00:00Z');

  function make(recent: number) {
    const repo = {
      countRecentPayments: jest.fn().mockResolvedValue(recent),
      blockUserForVelocity: jest.fn().mockResolvedValue(undefined),
    };
    return { service: new VelocityService(repo as never, config), repo };
  }

  it.each([0, 1, 4])('allows payment when %i recent payments are in the window', (n) => {
    const { service } = make(n);
    expect(service.evaluate(n, now)).toMatchObject({ blocked: false, blockedUntil: null });
  });

  it('the 6th payment inside the window blocks for 10 minutes', () => {
    const { service } = make(5);
    const decision = service.evaluate(5, now);
    expect(decision.blocked).toBe(true);
    expect(decision.blockedUntil).toEqual(new Date('2026-12-18T12:10:00Z'));
    expect(decision.reason).toContain('more than 5 payments in 60 seconds');
  });

  it('checkAndBlock counts from the window start and blocks on breach', async () => {
    const { service, repo } = make(5);
    const client = {} as never;
    const decision = await service.checkAndBlock(client, 'user-1', 'pay-new', now);
    expect(repo.countRecentPayments).toHaveBeenCalledWith(
      client, 'user-1', 'pay-new', new Date('2026-12-18T11:59:00Z'),
    );
    expect(decision.blocked).toBe(true);
    expect(repo.blockUserForVelocity).toHaveBeenCalledWith(
      client, 'user-1', new Date('2026-12-18T12:10:00Z'), expect.stringContaining('Velocity limit'),
    );
  });

  it('checkAndBlock does not block under the limit', async () => {
    const { service, repo } = make(2);
    const decision = await service.checkAndBlock({} as never, 'user-1', 'pay-new', now);
    expect(decision.blocked).toBe(false);
    expect(repo.blockUserForVelocity).not.toHaveBeenCalled();
  });
});

describe('AuditService', () => {
  function make() {
    const repo = {
      insert: jest.fn().mockResolvedValue(undefined),
      list: jest.fn().mockResolvedValue([
        {
          id: 'a1', actor_id: 'admin-1', actor_role: 'admin', action: 'user.blocked',
          entity_type: 'user', entity_reference: 'user-1', amount: null,
          reason: 'fraud', metadata: {}, created_at: new Date(),
        },
      ]),
    };
    return { service: new AuditService(repo as never), repo };
  }

  const entry = {
    actorId: 'admin-1', actorRole: 'admin', action: 'wallet.topup',
    entityType: 'wallet', entityReference: 'wallet-1', amount: '50.00',
    reason: 'top-up', metadata: {},
  } as never;

  it('records a valid entry', async () => {
    const { service, repo } = make();
    await service.record({} as never, entry);
    expect(repo.insert).toHaveBeenCalled();
  });

  it('rejects a blank entity reference and a malformed amount', async () => {
    const { service } = make();
    await expect(
      service.record({} as never, { ...(entry as object), entityReference: '  ' } as never),
    ).rejects.toMatchObject({ statusCode: 500 });
    await expect(
      service.record({} as never, { ...(entry as object), amount: '12.345' } as never),
    ).rejects.toMatchObject({ statusCode: 500 });
    await expect(
      service.record({} as never, { ...(entry as object), amount: null } as never),
    ).resolves.toBeUndefined();
  });

  it('lists entries as DTOs', async () => {
    const { service } = make();
    const rows = await service.list({ limit: 10, offset: 0 });
    expect(rows[0]).toMatchObject({ actorId: 'admin-1', entityReference: 'user-1' });
  });
});
