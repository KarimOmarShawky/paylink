import { EventEmitter } from 'events';
import { startServer } from './bootstrap';

function fakeServer() {
  return new EventEmitter() as never;
}

describe('startServer', () => {
  it('runs migrations before listening', async () => {
    const order: string[] = [];
    const server = fakeServer();

    await startServer({
      port: 3000,
      runMigrationsOnStartup: true,
      runMigrations: async () => {
        order.push('migrations');
      },
      createApp: () => ({
        listen: (_port, callback) => {
          order.push('listen');
          callback();
          return server;
        },
      }),
      logger: { log: jest.fn(), warn: jest.fn() },
    });

    expect(order).toEqual(['migrations', 'listen']);
  });

  it('does not listen when migrations fail', async () => {
    const listen = jest.fn();

    await expect(
      startServer({
        port: 3000,
        runMigrationsOnStartup: true,
        runMigrations: async () => {
          throw new Error('Migration 011_future.sql failed');
        },
        createApp: () => ({ listen }),
        logger: { log: jest.fn(), warn: jest.fn() },
      }),
    ).rejects.toThrow('Migration 011_future.sql failed');
    expect(listen).not.toHaveBeenCalled();
  });
});
