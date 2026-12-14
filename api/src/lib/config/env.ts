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

export const env = {
  db: {
    url: required('DATABASE_URL'),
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
};
