import { describe, expect, it, jest } from '@jest/globals';
import {
  InMemoryEventBus,
  RedisStreamClient,
  RedisStreamEventBus,
  StreamReadResponse,
} from './event-bus';

class FakeRedisStreamClient implements RedisStreamClient {
  entries: Array<{ id: string; fields: string[] }> = [];
  acked: string[] = [];
  groups = new Set<string>();
  failXadd = false;
  private seq = 0;

  async xadd(_key: string, _id: string, ...args: string[]): Promise<string> {
    if (this.failXadd) {
      throw new Error('ECONNREFUSED redis unavailable');
    }
    this.seq += 1;
    const entryId = `${Date.now()}-${this.seq}`;
    this.entries.push({ id: entryId, fields: args });
    return entryId;
  }

  async xgroup(
    _subcommand: 'CREATE',
    key: string,
    group: string,
  ): Promise<string> {
    const composite = `${key}:${group}`;
    if (this.groups.has(composite)) {
      throw new Error('BUSYGROUP Consumer Group name already exists');
    }
    this.groups.add(composite);
    return 'OK';
  }

  async xreadgroup(
    _groupToken: 'GROUP',
    _group: string,
    _consumer: string,
    _countToken: 'COUNT',
    count: number,
    _blockToken: 'BLOCK',
    _blockMs: number,
    _streamsToken: 'STREAMS',
    key: string,
    _id: string,
  ): Promise<StreamReadResponse> {
    const unread = this.entries.filter((entry) => !this.acked.includes(entry.id));
    if (unread.length === 0) {
      return null;
    }

    const batch = unread.slice(0, count);
    return [[key, batch.map((entry) => [entry.id, entry.fields])]];
  }

  async xack(_key: string, _group: string, ...ids: string[]): Promise<number> {
    this.acked.push(...ids);
    return ids.length;
  }
}

describe('EventBus (InMemory & Redis Streams)', () => {
  it('InMemoryEventBus delivers events and isolates failing subscribers', async () => {
    const bus = new InMemoryEventBus();
    const received: unknown[] = [];

    bus.subscribe('payment.settled', async () => {
      throw new Error('broken observer');
    });
    const unsubscribe = bus.subscribe<{ ref: string }>(
      'payment.settled',
      async (payload) => {
        received.push(payload);
      },
    );

    await expect(
      bus.publish('payment.settled', { ref: 'pay_1' }),
    ).resolves.toBeUndefined();
    expect(received).toEqual([{ ref: 'pay_1' }]);

    unsubscribe();
    expect(bus.subscriberCount('payment.settled')).toBe(1);
  });

  it('RedisStreamEventBus publishes with XADD, creates consumer group idempotently, consumes with XREADGROUP, and XACKs', async () => {
    const fakeRedis = new FakeRedisStreamClient();
    const bus = new RedisStreamEventBus(fakeRedis, {
      streamKey: 'paylink:events',
      consumerGroup: 'paylink-notifications',
      consumerName: 'api-test',
    });

    await bus.ensureConsumerGroup();
    // Second call must ignore BUSYGROUP.
    await expect(bus.ensureConsumerGroup()).resolves.toBeUndefined();

    const handler = jest.fn(async () => undefined);
    bus.subscribe('payment.settled', handler);

    await bus.publish('payment.settled', { paymentReference: 'pay_42' });
    expect(fakeRedis.entries).toHaveLength(1);

    const processed = await bus.consumeOnce('>');
    expect(processed).toBe(1);
    expect(handler).toHaveBeenCalledWith({ paymentReference: 'pay_42' });
    expect(fakeRedis.acked).toEqual([fakeRedis.entries[0]!.id]);
  });

  it('RedisStreamEventBus falls back to in-memory delivery if Redis XADD fails', async () => {
    const fakeRedis = new FakeRedisStreamClient();
    fakeRedis.failXadd = true;
    const bus = new RedisStreamEventBus(fakeRedis, {
      streamKey: 'paylink:events',
      consumerGroup: 'paylink-notifications',
      consumerName: 'api-test',
    });

    const received: unknown[] = [];
    bus.subscribe('payment.settled', (payload) => {
      received.push(payload);
    });

    await expect(
      bus.publish('payment.settled', { paymentReference: 'pay_fallback' }),
    ).resolves.toBeUndefined();
    expect(received).toEqual([{ paymentReference: 'pay_fallback' }]);
  });
});
