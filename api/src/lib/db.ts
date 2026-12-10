import { Pool, PoolClient } from 'pg';
import { env } from '../lib/config/env';

// Repositories normally query through the pool. Inside a transaction
// they must query through the transaction's single client instead.
export type DbExecutor = Pool | PoolClient;

export class Database {
  private static instance: Database;
  private readonly pool: Pool;

  private constructor() {
    this.pool = new Pool({
      connectionString: env.db.url,
    });
  }

  static getInstance(): Database {
    if (!Database.instance) {
      Database.instance = new Database();
    }
    return Database.instance;
  }

  getPool(): Pool {
    return this.pool;
  }

  // Run all work on one client. Every query in the callback must use
  // that client; using the pool would escape the transaction.
  async transaction<T>(
    work: (client: PoolClient) => Promise<T>,
  ): Promise<T> {
    const client = await this.pool.connect();

    try {
      await client.query('BEGIN');
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
}
