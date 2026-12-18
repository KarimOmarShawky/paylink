import bcrypt from 'bcrypt';
import type { Pool } from 'pg';
import { bootstrapAdmin } from './bootstrap-admin';

function fakePool(existingRows: Array<{ email: string; role: string }> = []) {
  const queries: Array<{ sql: string; values?: unknown[] }> = [];
  let inserted = false;
  const client = {
    query: jest.fn(async (sql: string, values?: unknown[]) => {
      queries.push({ sql, values });
      if (sql.includes('SELECT email, role')) {
        return { rows: existingRows };
      }
      if (sql.includes('INSERT INTO users')) {
        if (inserted) return { rows: [] };
        inserted = true;
        return { rows: [{ id: 'admin-id' }] };
      }
      return { rows: [] };
    }),
    release: jest.fn(),
  };
  const connect = jest.fn(async () => client);
  const pool = { connect } as unknown as Pool;
  return { pool, client, queries, connect };
}

const config = {
  email: 'Admin@PayLink.local',
  password: 'Admin123456!',
  name: 'PayLink Admin',
  phoneNumber: '+201000000001',
  nationalId: '29901011234567',
};

describe('bootstrapAdmin', () => {
  it('creates one admin with a bcrypt hash and wallet', async () => {
    const { pool, queries } = fakePool();
    const logger = { log: jest.fn(), warn: jest.fn() };

    const result = await bootstrapAdmin(pool, config, { logger });

    expect(result).toEqual({
      status: 'created',
      email: 'admin@paylink.local',
    });
    const insert = queries.find((q) => q.sql.includes('INSERT INTO users'));
    expect(insert?.sql).toContain("'admin'");
    expect(insert?.values?.[3]).toBe('admin@paylink.local');
    const hash = String(insert?.values?.[4]);
    expect(hash).not.toBe(config.password);
    await expect(bcrypt.compare(config.password, hash)).resolves.toBe(true);
    expect(
      queries.some((q) => q.sql.includes('INSERT INTO wallets')),
    ).toBe(true);
    expect(JSON.stringify(logger.log.mock.calls)).not.toContain(
      config.password,
    );
  });

  it('does not overwrite an existing account', async () => {
    const { pool, queries } = fakePool([
      { email: 'admin@paylink.local', role: 'customer' },
    ]);
    const logger = { log: jest.fn(), warn: jest.fn() };

    const result = await bootstrapAdmin(pool, config, { logger });

    expect(result.status).toBe('existing');
    expect(queries.some((q) => q.sql.includes('INSERT INTO users'))).toBe(
      false,
    );
    expect(queries.some((q) => q.sql.includes('UPDATE users'))).toBe(false);
    expect(logger.warn).toHaveBeenCalled();
  });

  it('skips missing or weak env without connecting', async () => {
    const { pool, connect } = fakePool();
    const logger = { log: jest.fn(), warn: jest.fn() };

    await expect(bootstrapAdmin(pool, {}, { logger })).resolves.toEqual({
      status: 'skipped',
      reason: 'admin env not set',
    });
    await expect(
      bootstrapAdmin(
        pool,
        { email: 'admin@paylink.local', password: 'short' },
        { logger },
      ),
    ).resolves.toEqual({ status: 'skipped', reason: 'weak admin password' });
    expect(connect).not.toHaveBeenCalled();
  });
});
