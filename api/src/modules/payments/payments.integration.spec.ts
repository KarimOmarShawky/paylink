import { readFileSync } from 'fs';
import { join } from 'path';
import { Pool } from 'pg';
import { LedgerRepository } from '../ledger/ledger.repo';
import { WalletRepository } from '../wallet/wallet.repo';
import { PaymentsRepository } from './payments.repo';
import { PaymentsService } from './payments.service';

// Real-database integration tests. They run only when
// TEST_DATABASE_URL points at a disposable Postgres database, e.g.:
//   TEST_DATABASE_URL=postgres://paylink_user:pass@localhost:5432/paylink_test npm test -- payments.integration
// Without it the suite is skipped (this environment has no Postgres),
// which Jest reports as skipped, never as passed.
const testDatabaseUrl = process.env.TEST_DATABASE_URL;
const describeDb = testDatabaseUrl ? describe : describe.skip;

describeDb('PaymentsService (real Postgres)', () => {
  let pool: Pool;
  let service: PaymentsService;
  const users: { id: string; role: string }[] = [];

  beforeAll(async () => {
    pool = new Pool({ connectionString: testDatabaseUrl });
    await pool.query(
      'DROP TABLE IF EXISTS payment_state_changes, payments, ledger_entries, wallets, users CASCADE',
    );
    for (const migration of [
      '001_user.sql',
      '002_wallet.sql',
      '003_ledger.sql',
      '005_payment.sql',
    ]) {
      const sql = readFileSync(
        join(__dirname, '../../lib/migrations', migration),
        'utf8',
      );
      await pool.query(sql);
    }

    const database = {
      transaction: async <T>(
        work: (client: never) => Promise<T>,
      ): Promise<T> => {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const result = await work(client as never);
          await client.query('COMMIT');
          return result;
        } catch (error) {
          await client.query('ROLLBACK');
          throw error;
        } finally {
          client.release();
        }
      },
    };
    service = new PaymentsService(
      new PaymentsRepository(pool),
      new WalletRepository(pool),
      new LedgerRepository(pool),
      database as never,
      () => '2.50',
    );

    for (const suffix of ['a', 'b']) {
      const user = await pool.query<{ id: string }>(
        `INSERT INTO users (national_id, full_name, phone_number, email, password_hash)
         VALUES ($1, $2, $3, $4, 'hash') RETURNING id`,
        [
          `national-${suffix}`,
          `User ${suffix}`,
          `0100000000${suffix}`,
          `user-${suffix}@example.com`,
        ],
      );
      const userId = user.rows[0]?.id as string;
      users.push({ id: userId, role: 'customer' });
      const wallet = await pool.query<{ id: string }>(
        'INSERT INTO wallets (user_id) VALUES ($1) RETURNING id',
        [userId],
      );
      await pool.query(
        `INSERT INTO ledger_entries (wallet_id, type, bucket, amount, reference)
         VALUES ($1, 'topup', 'available', 500.00, 'topup:card')`,
        [wallet.rows[0]?.id],
      );
    }
  });

  afterAll(async () => {
    await pool.end();
  });

  const payAs = (user: { id: string; role: string }, key: string) =>
    service.createPayment(user, key, {
      billerCode: 'electroco',
      serviceCode: 'electricity',
      billReference: '123456',
      amount: '200.00',
    });

  it('concurrent duplicate requests charge exactly once', async () => {
    const [first, second] = await Promise.all([
      payAs(users[0] as never, 'db-dup-key'),
      payAs(users[0] as never, 'db-dup-key'),
    ]);
    expect(second.reference).toBe(first.reference);
    const charges = await pool.query<{ count: string }>(
      "SELECT COUNT(*)::text AS count FROM ledger_entries WHERE type = 'charge'",
    );
    expect(charges.rows[0]?.count).toBe('1');
  });

  it('the same key for two users creates two payments in the DB', async () => {
    const first = await payAs(users[0] as never, 'db-shared-key');
    const second = await payAs(users[1] as never, 'db-shared-key');
    expect(second.reference).not.toBe(first.reference);
    expect(second.userId).toBe(users[1]?.id);
  });
});
