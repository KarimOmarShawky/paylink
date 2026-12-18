import { Server } from 'http';

export interface StartServerOptions {
  port: number;
  runMigrationsOnStartup: boolean;
  runMigrations: () => Promise<unknown>;
  bootstrapAdmin?: () => Promise<unknown>;
  createApp: () =>
    | {
        listen: (port: number, callback: () => void) => Server;
      }
    | Promise<{
        listen: (port: number, callback: () => void) => Server;
      }>;
  logger?: Pick<Console, 'log' | 'warn'>;
}

export async function startServer(
  options: StartServerOptions,
): Promise<Server> {
  const logger = options.logger ?? console;

  if (options.runMigrationsOnStartup) {
    // Migrations and seed finish before listen(): a failed migration
    // means no port is opened and no traffic is accepted.
    await options.runMigrations();
  } else {
    logger.warn(
      'RUN_MIGRATIONS_ON_STARTUP=false; starting without applying migrations.',
    );
  }

  if (options.bootstrapAdmin) {
    await options.bootstrapAdmin();
  }

  const app = await options.createApp();
  return new Promise<Server>((resolve, reject) => {
    const server = app.listen(options.port, () => {
      logger.log(`PayLink API listening on port ${options.port}`);
      queueMicrotask(() => resolve(server));
    });
    server.once('error', reject);
  });
}
