import bcrypt from 'bcrypt';
import { createHash } from 'crypto';
import type { Pool, PoolClient } from 'pg';

export interface AdminBootstrapConfig {
  email?: string;
  password?: string;
  name?: string;
  phoneNumber?: string;
  nationalId?: string;
}

export type AdminBootstrapResult =
  | { status: 'created'; email: string }
  | { status: 'existing'; email: string }
  | { status: 'skipped'; reason: string };

interface AdminBootstrapOptions {
  hashPassword?: (password: string) => Promise<string>;
  logger?: Pick<Console, 'log' | 'warn'>;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const WEAK_PASSWORDS = new Set([
  'admin',
  'admin123',
  'password',
  'password123',
  'changeme',
  'letmein',
]);

function clean(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function placeholderIdentity(email: string): {
  nationalId: string;
  phoneNumber: string;
} {
  const digest = createHash('sha256').update(email).digest('hex');
  return {
    nationalId: `ADMIN-${digest.slice(0, 20)}`,
    phoneNumber: `+2000${digest.replace(/\D/g, '').padEnd(9, '0').slice(0, 9)}`,
  };
}

export async function bootstrapAdmin(
  pool: Pool,
  config: AdminBootstrapConfig,
  options: AdminBootstrapOptions = {},
): Promise<AdminBootstrapResult> {
  const logger = options.logger ?? console;
  const email = clean(config.email)?.toLowerCase();
  const password = config.password;
  const name = clean(config.name) ?? 'PayLink Admin';

  if (!email && !password) {
    logger.warn(
      'Admin bootstrap skipped: ADMIN_EMAIL and ADMIN_PASSWORD are not set.',
    );
    return { status: 'skipped', reason: 'admin env not set' };
  }

  if (!email || !password) {
    logger.warn(
      'Admin bootstrap skipped: ADMIN_EMAIL and ADMIN_PASSWORD must both be set.',
    );
    return { status: 'skipped', reason: 'admin env incomplete' };
  }

  if (!EMAIL_PATTERN.test(email)) {
    logger.warn('Admin bootstrap skipped: ADMIN_EMAIL is not a valid email.');
    return { status: 'skipped', reason: 'invalid admin email' };
  }

  if (password.length < 12 || WEAK_PASSWORDS.has(password.toLowerCase())) {
    logger.warn(
      'Admin bootstrap skipped: ADMIN_PASSWORD must be at least 12 characters and not a common weak password.',
    );
    return { status: 'skipped', reason: 'weak admin password' };
  }

  const placeholder = placeholderIdentity(email);
  const nationalId = clean(config.nationalId) ?? placeholder.nationalId;
  const phoneNumber = clean(config.phoneNumber) ?? placeholder.phoneNumber;
  const hashPassword =
    options.hashPassword ?? ((value: string) => bcrypt.hash(value, 12));
  const passwordHash = await hashPassword(password);

  const client: PoolClient = await pool.connect();
  try {
    await client.query('BEGIN');

    const existing = await client.query<{ email: string; role: string }>(
      `SELECT email, role
         FROM users
        WHERE email = $1 OR national_id = $2 OR phone_number = $3
        LIMIT 1`,
      [email, nationalId, phoneNumber],
    );

    if (existing.rows[0]) {
      await client.query('COMMIT');
      if (existing.rows[0].role !== 'admin') {
        logger.warn(
          'Admin bootstrap skipped: an existing account uses the configured admin identity; its role and password were not changed.',
        );
      } else {
        logger.log(`Admin account already exists for ${email}; left unchanged.`);
      }
      return { status: 'existing', email };
    }

    const inserted = await client.query<{ id: string }>(
      `INSERT INTO users (
         national_id,
         full_name,
         phone_number,
         email,
         password_hash,
         role,
         verification_level,
         status
       )
       VALUES ($1, $2, $3, $4, $5, 'admin', 'verified', 'active')
       ON CONFLICT DO NOTHING
       RETURNING id`,
      [nationalId, name, phoneNumber, email, passwordHash],
    );

    const adminId = inserted.rows[0]?.id;
    if (!adminId) {
      await client.query('COMMIT');
      logger.log(`Admin account already exists for ${email}; left unchanged.`);
      return { status: 'existing', email };
    }

    await client.query(
      `INSERT INTO wallets (user_id)
       VALUES ($1)
       ON CONFLICT (user_id) DO NOTHING`,
      [adminId],
    );

    await client.query('COMMIT');
    logger.log(`Admin account created for ${email}.`);
    return { status: 'created', email };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
