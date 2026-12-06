import { RedisConnectionProvider } from './redis';
import { env } from '../config/env';

export const cacheProvider = new RedisConnectionProvider({
  host: env.redis.redisHost,
  port: env.redis.redisPort,
  password: env.redis.redisPassword || '',
});