import bcrypt from 'bcrypt';

// Avoid loading env.ts (requires DATABASE_URL) through the real jwt module.
jest.mock('../../lib/auth/jwt', () => ({
  signAccessToken: () => 'test-token',
}));

import { UserService } from './user.service';
import { RegisterUserDTOType } from './user.dto';
import { Role, User, UserStatus, VerificationLevel } from './user.model';
const admin = { id: 'admin-1', role: 'admin' };
class FakeAudit {
  entries: Array<Record<string, unknown>> = [];
  async record(_client: unknown, entry: Record<string, unknown>) {
    this.entries.push(entry);
  }
}
const fakeDatabase = {
  transaction: async <T,>(work: (client: never) => Promise<T>): Promise<T> =>
    work(undefined as never),
};


const makeUser = (over: Partial<User> = {}): User => ({
  id: 'u1',
  national_id: '29901011234567',
  full_name: 'Karim Omar',
  phone_number: '01001234567',
  email: 'karim@example.com',
  password_hash: 'x',
  role: Role.Customer,
  verification_level: VerificationLevel.Basic,
  status: UserStatus.Active,
  blocked_until: null,
  block_reason: null,
  created_at: new Date(),
  updated_at: new Date(),
  ...over,
});

class FakeRepo {
  users: User[] = [];

  async createUser(data: Partial<User>) {
    if (this.users.some((u) => u.email === data.email)) {
      const e = new Error('duplicate') as Error & { code?: string };
      e.code = '23505';
      throw e;
    }
    const u = makeUser({ ...data, id: `u${this.users.length + 1}` });
    this.users.push(u);
    return u;
  }

  async findByEmail(email: string) {
    return this.users.find((u) => u.email === email) ?? null;
  }

  async findById(id: string) {
    return this.users.find((u) => u.id === id) ?? null;
  }

  async updateVerificationLevel(id: string, level: VerificationLevel) {
    const u = await this.findById(id);
    if (u) u.verification_level = level;
    return u;
  }

  async blockUser(id: string, reason: string, until: Date | null) {
    const u = await this.findById(id);
    if (u) {
      u.status = UserStatus.Blocked;
      u.block_reason = reason;
      u.blocked_until = until;
    }
    return u;
  }

  async unblockUser(id: string) {
    const u = await this.findById(id);
    if (u) {
      u.status = UserStatus.Active;
      u.block_reason = null;
      u.blocked_until = null;
    }
    return u;
  }
}

class FakeWalletRepo {
  wallets: { id: string; user_id: string }[] = [];
  failCreate = false;

  async createWallet(userId: string) {
    if (this.failCreate) {
      throw new Error('wallet creation failed');
    }

    const wallet = {
      id: `w${this.wallets.length + 1}`,
      user_id: userId,
    };
    this.wallets.push(wallet);
    return wallet;
  }
}

class FakeDatabase {
  constructor(
    private readonly userRepo: FakeRepo,
    private readonly walletRepo: FakeWalletRepo,
  ) {}

  async transaction<T>(work: (client: never) => Promise<T>): Promise<T> {
    const usersBefore = [...this.userRepo.users];
    const walletsBefore = [...this.walletRepo.wallets];

    try {
      return await work(undefined as never);
    } catch (err) {
      this.userRepo.users = usersBefore;
      this.walletRepo.wallets = walletsBefore;
      throw err;
    }
  }
}

const registerData: RegisterUserDTOType = {
  nationalId: '29901011234567',
  fullName: 'Karim Omar',
  phoneNumber: '01001234567',
  email: 'karim@example.com',
  password: 'secret123',
  role: Role.Customer,
};

describe('UserService', () => {
  let repo: FakeRepo;
  let walletRepo: FakeWalletRepo;
  let service: UserService;
  let audit: FakeAudit;

  beforeEach(() => {
    repo = new FakeRepo();
    walletRepo = new FakeWalletRepo();
    audit = new FakeAudit();
    service = new UserService(
      repo as never,
      walletRepo as never,
      new FakeDatabase(repo, walletRepo) as never,
      audit as never,
    );
  });

  it('registers a user with hashed password', async () => {
    const dto = await service.register(registerData);
    expect(dto.role).toBe(Role.Customer);
    expect(dto.verificationLevel).toBe(VerificationLevel.Basic);
    expect(repo.users[0].password_hash).not.toBe('secret123');
    expect(
      await bcrypt.compare('secret123', repo.users[0].password_hash),
    ).toBe(true);
  });

  it('creates an empty wallet with the user', async () => {
    const dto = await service.register(registerData);

    expect(walletRepo.wallets).toEqual([{ id: 'w1', user_id: dto.id }]);
  });

  it('rolls back the user when wallet creation fails', async () => {
    walletRepo.failCreate = true;

    await expect(service.register(registerData)).rejects.toThrow(
      'wallet creation failed',
    );
    expect(repo.users).toEqual([]);
    expect(walletRepo.wallets).toEqual([]);
  });

  it('rejects duplicate email with 409', async () => {
    await service.register(registerData);
    await expect(service.register(registerData)).rejects.toMatchObject({
      statusCode: 409,
    });
  });

  it('rejects login with wrong password (401)', async () => {
    await service.register(registerData);
    await expect(
      service.login({ email: 'karim@example.com', password: 'wrong' }),
    ).rejects.toMatchObject({ statusCode: 401 });
  });

  it('rejects login for blocked user (403)', async () => {
    const dto = await service.register(registerData);
    await service.blockUser(admin, dto.id, { reason: 'test' });
    expect(audit.entries).toContainEqual(expect.objectContaining({ actorId: 'admin-1', action: 'user.blocked', entityReference: dto.id, reason: 'test' }));
    await expect(
      service.login({ email: 'karim@example.com', password: 'secret123' }),
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it('returns 404 for unknown user', async () => {
    await expect(service.getUserById('nope')).rejects.toMatchObject({
      statusCode: 404,
    });
  });
});
