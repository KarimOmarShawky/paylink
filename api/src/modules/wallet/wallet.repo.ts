import { Pool, PoolClient } from 'pg';
import { Wallet } from './wallet.model';

const WALLET_COLUMNS = `
  id,
  user_id,
  created_at,
  updated_at
`;

export class WalletRepository {
  constructor(private readonly db: Pool) {}

  // Create the empty wallet that belongs to a newly registered user.
  // The caller passes the transaction client so the user and wallet
  // are committed together or rolled back together.
  async createWallet(userId: string, client: PoolClient): Promise<Wallet> {
    const result = await client.query<Wallet>(
      `
        INSERT INTO wallets (user_id)
        VALUES ($1)
        RETURNING ${WALLET_COLUMNS}
      `,
      [userId],
    );

    const wallet = result.rows[0];

    if (!wallet) {
      throw new Error('Failed to create wallet');
    }

    return wallet;
  }

  async findByUserId(userId: string): Promise<Wallet | null> {
    const result = await this.db.query<Wallet>(
      `
        SELECT ${WALLET_COLUMNS}
        FROM wallets
        WHERE user_id = $1
        LIMIT 1
      `,
      [userId],
    );

    return result.rows[0] ?? null;
  }

  // Lock the wallet row until the surrounding transaction ends, so
  // concurrent money operations on one wallet run one at a time.
  async findByUserIdForUpdate(
    userId: string,
    client: PoolClient,
  ): Promise<Wallet | null> {
    const result = await client.query<Wallet>(
      `
        SELECT ${WALLET_COLUMNS}
        FROM wallets
        WHERE user_id = $1
        LIMIT 1
        FOR UPDATE
      `,
      [userId],
    );

    return result.rows[0] ?? null;
  }
}
