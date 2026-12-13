// In-memory cache double; the real provider needs Redis + env.
const store = new Map<string, string>();
jest.mock('../cache/init', () => ({
  cacheProvider: {
    get: async (key: string) => store.get(key) ?? null,
    set: async (key: string, value: string) => {
      store.set(key, value);
    },
  },
}));

import { buildIdempotencyCacheKey, idempotencyMiddleware } from './idempotency';

function fakeExchange(userId: string, key: string, body: unknown) {
  const req = {
    method: 'POST',
    path: '/',
    headers: { 'idempotency-key': key },
    body,
    user: { id: userId, role: 'customer' },
  } as never;
  const res = {
    statusCode: 200,
    body: undefined as unknown,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    },
  };
  return { req, res };
}

describe('idempotencyMiddleware', () => {
  beforeEach(() => store.clear());

  it('binds the cache key to the user', () => {
    expect(buildIdempotencyCacheKey('user-1', 'POST', '/', 'k')).not.toBe(
      buildIdempotencyCacheKey('user-2', 'POST', '/', 'k'),
    );
  });

  it('two users with the same key never replay each other', async () => {
    const middleware = idempotencyMiddleware({ required: true });

    const first = fakeExchange('user-1', 'shared', { amount: '200.00' });
    let firstRan = false;
    await middleware(first.req, first.res as never, () => {
      firstRan = true;
    });
    expect(firstRan).toBe(true);
    first.res.json({ reference: 'pay_user1', balance: '297.50' });

    const second = fakeExchange('user-2', 'shared', { amount: '200.00' });
    let secondRan = false;
    await middleware(second.req, second.res as never, () => {
      secondRan = true;
    });
    // The second user runs their own handler instead of receiving
    // the first user's stored response.
    expect(secondRan).toBe(true);
    expect(second.res.body).toBeUndefined();
  });

  it('same user and key with a different body gets 409', async () => {
    const middleware = idempotencyMiddleware({ required: true });
    const first = fakeExchange('user-1', 'k1', { amount: '200.00' });
    await middleware(first.req, first.res as never, () => undefined);
    first.res.json({ reference: 'pay_1' });

    const retry = fakeExchange('user-1', 'k1', { amount: '100.00' });
    let ran = false;
    await middleware(retry.req, retry.res as never, () => {
      ran = true;
    });
    expect(ran).toBe(false);
    expect(retry.res.statusCode).toBe(409);
  });

  it('same user, key and body replays the stored response', async () => {
    const middleware = idempotencyMiddleware({ required: true });
    const first = fakeExchange('user-1', 'k2', { amount: '200.00' });
    await middleware(first.req, first.res as never, () => undefined);
    first.res.json({ reference: 'pay_1' });

    const retry = fakeExchange('user-1', 'k2', { amount: '200.00' });
    await middleware(retry.req, retry.res as never, () => undefined);
    expect(retry.res.body).toEqual({ reference: 'pay_1' });
  });

  it('an overlong key is a 400', async () => {
    const middleware = idempotencyMiddleware({ required: true });
    const exchange = fakeExchange('user-1', 'k'.repeat(129), {});
    let ran = false;
    await middleware(exchange.req, exchange.res as never, () => {
      ran = true;
    });
    expect(ran).toBe(false);
    expect(exchange.res.statusCode).toBe(400);
  });
});
