import Redis from 'ioredis';

interface RedisConfig {
  host: string;
  port: number;
  password?: string;
}

export class RedisConnectionProvider {
  client: Redis;

  constructor(config: RedisConfig) {
    this.client = new Redis({
      host: config.host,
      port: config.port,
      password: config.password,
      lazyConnect: true,
      maxLoadingRetryTime: 3,
    });
    this.client.on('error', (err: Error) => {
      console.log('redis client error:', err.message);
    });
    this.client.connect().catch((err: Error) => {
      console.log('redis connection to server error:', err.message);
    });
  }

  async set(key: string, value: string, ttl: number): Promise<'OK'> {
    return this.client.set(key, value, 'EX', ttl);
  }

  async get(key: string): Promise<string | null> {
    return this.client.get(key);
  }

  async del(key: string): Promise<number> {
    return this.client.del(key);
  }
}
