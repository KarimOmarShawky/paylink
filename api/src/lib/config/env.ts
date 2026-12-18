import dotenv from 'dotenv';

dotenv.config();

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Environment variable ${name} is required`);
  }
  return value;
}

function optional(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? value : undefined;
}

function nonNegativeInt(name: string, fallback: number): number {
  const raw = optional(name);
  if (raw === undefined) {
    return fallback;
  }

  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new Error(
      `Environment variable ${name} must be a non-negative integer`,
    );
  }

  return parsed;
}

function booleanFlag(name: string, fallback: boolean): boolean {
  const raw = optional(name);
  if (raw === undefined) {
    return fallback;
  }

  if (raw.toLowerCase() === 'true') {
    return true;
  }

  if (raw.toLowerCase() === 'false') {
    return false;
  }

  throw new Error(
    `Environment variable ${name} must be 'true' or 'false'`,
  );
}

function eventBusDriver(fallback: 'redis' | 'memory'): 'redis' | 'memory' {
  const raw = optional('EVENT_BUS_DRIVER')?.toLowerCase();
  if (!raw) {
    return fallback;
  }
  if (raw === 'redis' || raw === 'memory') {
    return raw;
  }
  throw new Error("Environment variable EVENT_BUS_DRIVER must be 'redis' or 'memory'");
}

export const env = {
  db: {
    url: required('DATABASE_URL'),
    runMigrationsOnStartup: booleanFlag(
      'RUN_MIGRATIONS_ON_STARTUP',
      true,
    ),
  },
  admin: {
    email: optional('ADMIN_EMAIL'),
    password: process.env.ADMIN_PASSWORD,
    name: optional('ADMIN_NAME'),
    phoneNumber: optional('ADMIN_PHONE'),
    nationalId: optional('ADMIN_NATIONAL_ID'),
  },
  redis: {
    redisHost: optional('REDIS_HOST') ?? 'localhost',
    redisPort: Number(optional('REDIS_PORT') ?? '6379'),
    redisPassword: optional('REDIS_PASSWORD'),
  },
  jwt: {
    // Set a long random JWT_SECRET in .env / docker-compose.
    // The fallback is only so local development runs out of the box.
    secret: optional('JWT_SECRET') ?? 'dev-only-secret-change-me',
    expiresIn: optional('JWT_EXPIRES_IN') ?? '1d',
  },
  notification: {
    maxRetries: nonNegativeInt('NOTIFICATION_MAX_RETRIES', 3),
    retryDelayMs: nonNegativeInt('NOTIFICATION_RETRY_DELAY_MS', 100),
    smsProviderEnabled: booleanFlag('SMS_PROVIDER_ENABLED', true),
    pushProviderEnabled: booleanFlag('PUSH_PROVIDER_ENABLED', true),
    emailProviderEnabled: booleanFlag('EMAIL_PROVIDER_ENABLED', true),
  },
  reconciliation: {
    relayIntervalMs:
      nonNegativeInt('RECONCILIATION_RELAY_INTERVAL_MS', 60_000) || 60_000,
    relayMaxAttempts:
      nonNegativeInt('RECONCILIATION_RELAY_MAX_ATTEMPTS', 10) || 10,
    relayUnprocessedGraceSeconds: nonNegativeInt(
      'RECONCILIATION_RELAY_UNPROCESSED_GRACE_SECONDS',
      300,
    ),
    relayLeaseSeconds:
      nonNegativeInt('RECONCILIATION_RELAY_LEASE_SECONDS', 120) || 120,
  },
  eventBus: {
    driver: eventBusDriver(process.env.NODE_ENV === 'test' ? 'memory' : 'redis'),
    streamKey: optional('REDIS_EVENT_STREAM') ?? 'paylink:events',
    consumerGroup: optional('REDIS_EVENT_GROUP') ?? 'paylink-notifications',
    // Stable per instance: HOSTNAME is stable for a container's lifetime;
    // XAUTOCLAIM recovers pending entries when an instance is replaced.
    consumerName:
      optional('REDIS_EVENT_CONSUMER') ??
      `api-${optional('HOSTNAME') ?? 'consumer-1'}`,
    blockMs: nonNegativeInt('REDIS_EVENT_BLOCK_MS', 2000),
    batchSize: nonNegativeInt('REDIS_EVENT_BATCH_SIZE', 20) || 20,
    pendingMinIdleMs: nonNegativeInt(
      'REDIS_EVENT_PENDING_MIN_IDLE_MS',
      30_000,
    ),
    maxDeliveryAttempts:
      nonNegativeInt('REDIS_EVENT_MAX_DELIVERY_ATTEMPTS', 5) || 5,
    deadLetterStreamKey:
      optional('REDIS_EVENT_DEAD_LETTER_STREAM') ??
      'paylink:events:dead-letter',
  },
};
