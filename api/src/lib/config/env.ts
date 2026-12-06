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
};
