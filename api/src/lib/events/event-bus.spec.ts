import { describe, expect, it, jest } from '@jest/globals';
import {
  createConfiguredEventBus,
  InMemoryEventBus,
  RedisStreamClient,
  RedisStreamEventBus,
  StreamAutoClaimResponse,
  StreamPendingEntry,
  StreamReadResponse,
} from './event-bus';

interface FakeEntry {
  id: string;
  fields: string[];
  consumer: string | null;
  deliveries: number;
  idleMs: number;
}

class FakeRedisStreamClient implements RedisStreamClient {
  entries: FakeEntry[] = [];
  deadLetters: Array<{ id: string; fields: string[] }> = [];
  acked: string[] = [];
  groups = new Set<string>();
  groupStartIds: string[] = [];
  failXadd = false;
  failXgroup = false;
  hangXgroup = false;
  calls: string[] = [];
  private seq = 0;

  async xadd(key: string, _id: string, ...args: string[]): Promise<string> {
    this.calls.push('xadd');
    if (this.failXadd) {
      throw new Error('ECONNREFUSED redis unavailable');
    }
    this.seq += 1;
    const entryId = `${Date.now()}-${this.seq}`;
    if (key.endsWith(':dead-letter')) {
      this.deadLetters.push({ id: entryId, fields: args });
    } else {
      this.entries.push({
        id: entryId,
        fields: args,
        consumer: null,
        deliveries: 0,
        idleMs: 0,
      });
    }
    return entryId;
  }

  async xgroup(
    _subcommand: 'CREATE',
    key: string,
    group: string,
    id: string,
  ): Promise<string> {
    this.calls.push('xgroup');
    if (this.failXgroup) {
      throw new Error('ECONNREFUSED redis unavailable');
    }
    if (this.hangXgroup) {
      return new Promise<string>(() => undefined);
    }
    const composite = `${key}:${group}`;
    if (this.groups.has(composite)) {
      throw new Error('BUSYGROUP Consumer Group name already exists');
    }
    this.groups.add(composite);
    this.groupStartIds.push(id);
    return 'OK';
  }

  async xreadgroup(
    _groupToken: 'GROUP',
    _group: string,
    consumer: string,
    _countToken: 'COUNT',
    count: number,
    _blockToken: 'BLOCK',
    _blockMs: number,
    _streamsToken: 'STREAMS',
    key: string,
    id: string,
  ): Promise<StreamReadResponse> {
    const available = this.entries.filter(
      (entry) =>
        !this.acked.includes(entry.id) &&
        (id === '>' ? entry.consumer === null : entry.consumer === consumer),
    );
    if (available.length === 0) {
      return null;
    }

    const batch = available.slice(0, count);
    for (const entry of batch) {
      entry.consumer = consumer;
      entry.deliveries += 1;
      entry.idleMs = 0;
    }
    return [[key, batch.map((entry) => [entry.id, entry.fields])]];
  }

  async xack(_key: string, _group: string, ...ids: string[]): Promise<number> {
    this.acked.push(...ids);
    return ids.length;
  }

  async xpending(
    _key: string,
    _group: string,
    start: string,
    end: string,
    count: number,
    consumer?: string,
  ): Promise<StreamPendingEntry[]> {
    return this.entries
      .filter(
        (entry) =>
          entry.consumer !== null &&
          !this.acked.includes(entry.id) &&
          entry.id >= start &&
          entry.id <= end &&
          (!consumer || entry.consumer === consumer),
      )
      .slice(0, count)
      .map((entry) => [
        entry.id,
        entry.consumer as string,
        entry.idleMs,
        entry.deliveries,
      ]);
  }

  async xautoclaim(
    _key: string,
    _group: string,
    consumer: string,
    minIdleMs: number,
    _start: string,
    _countToken: 'COUNT',
    count: number,
  ): Promise<StreamAutoClaimResponse> {
    const claimable = this.entries
      .filter(
        (entry) =>
          entry.consumer !== null &&
          !this.acked.includes(entry.id) &&
          entry.idleMs >= minIdleMs,
      )
      .slice(0, count);
    for (const entry of claimable) {
      entry.consumer = consumer;
      entry.deliveries += 1;
      entry.idleMs = 0;
    }
    return [
      '0-0',
      claimable.map((entry) => [entry.id, entry.fields]),
      [],
    ];
  }

  makePendingIdle(idleMs: number): void {
    for (const entry of this.entries) {
      if (entry.consumer !== null && !this.acked.includes(entry.id)) {
        entry.idleMs = idleMs;
      }
    }
  }
}

function makeBus(
  fakeRedis: FakeRedisStreamClient,
  overrides: Partial<ConstructorParameters<typeof RedisStreamEventBus>[1]> = {},
): RedisStreamEventBus {
  return new RedisStreamEventBus(fakeRedis, {
    streamKey: 'paylink:events',
    consumerGroup: 'paylink-notifications',
    consumerName: 'api-test',
    pendingMinIdleMs: 1_000,
    maxDeliveryAttempts: 5,
    ...overrides,
  });
}

describe('EventBus (InMemory & Redis Streams)', () => {
  it('InMemoryEventBus runs every subscriber, then throws so failure is not lost', async () => {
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
    ).rejects.toThrow('1 event subscriber(s) failed');
    expect(received).toEqual([{ ref: 'pay_1' }]);

    unsubscribe();
    expect(bus.subscriberCount('payment.settled')).toBe(1);
  });

  it('creates a new consumer group at $ and ignores BUSYGROUP', async () => {
    const fakeRedis = new FakeRedisStreamClient();
    const bus = makeBus(fakeRedis);

    await bus.ensureConsumerGroup();
    await expect(bus.ensureConsumerGroup()).resolves.toBeUndefined();

    expect(fakeRedis.groupStartIds).toEqual(['$']);
  });

  it('publishes with XADD, consumes with XREADGROUP, and XACKs after success', async () => {
    const fakeRedis = new FakeRedisStreamClient();
    const bus = makeBus(fakeRedis);
    await bus.ensureConsumerGroup();

    const handler = jest.fn(async () => undefined);
    bus.subscribe('payment.settled', handler);

    await bus.publish('payment.settled', { paymentReference: 'pay_42' });
    expect(fakeRedis.entries).toHaveLength(1);

    const processed = await bus.consumeOnce('>');
    expect(processed).toBe(1);
    expect(handler).toHaveBeenCalledWith({ paymentReference: 'pay_42' });
    expect(fakeRedis.acked).toEqual([fakeRedis.entries[0]!.id]);
  });

  it('does not ACK a failed entry and recovers it with XAUTOCLAIM', async () => {
    const fakeRedis = new FakeRedisStreamClient();
    const bus = makeBus(fakeRedis);
    await bus.ensureConsumerGroup();

    let attempts = 0;
    bus.subscribe('payment.settled', async () => {
      attempts += 1;
      if (attempts === 1) {
        throw new Error('database unavailable');
      }
    });

    await bus.publish('payment.settled', { paymentReference: 'pay_retry' });
    await expect(bus.consumeOnce('>')).resolves.toBe(0);
    expect(fakeRedis.acked).toEqual([]);
    expect(fakeRedis.entries[0]).toMatchObject({
      consumer: 'api-test',
      deliveries: 1,
    });

    // Not idle long enough yet: XAUTOCLAIM must not steal it.
    await expect(bus.recoverPendingOnce()).resolves.toBe(0);
    expect(attempts).toBe(1);

    fakeRedis.makePendingIdle(1_000);
    await expect(bus.recoverPendingOnce()).resolves.toBe(1);
    expect(attempts).toBe(2);
    expect(fakeRedis.acked).toEqual([fakeRedis.entries[0]!.id]);
    expect(fakeRedis.deadLetters).toEqual([]);
  });

  it('dead-letters a poison entry after max delivery attempts, then ACKs', async () => {
    const fakeRedis = new FakeRedisStreamClient();
    const bus = makeBus(fakeRedis, { maxDeliveryAttempts: 2 });
    await bus.ensureConsumerGroup();
    bus.subscribe('payment.settled', async () => {
      throw new Error('always fails');
    });

    await bus.publish('payment.settled', { paymentReference: 'pay_poison' });
    await expect(bus.consumeOnce('>')).resolves.toBe(0);
    expect(fakeRedis.acked).toEqual([]);

    fakeRedis.makePendingIdle(1_000);
    await expect(bus.recoverPendingOnce()).resolves.toBe(1);
    expect(fakeRedis.acked).toEqual([fakeRedis.entries[0]!.id]);
    expect(fakeRedis.deadLetters).toHaveLength(1);
    expect(fakeRedis.deadLetters[0]!.fields.join(' ')).toContain('always fails');
    expect(fakeRedis.deadLetters[0]!.fields).toContain('2');
  });

  it('dead-letters a malformed entry instead of ACKing it silently', async () => {
    const fakeRedis = new FakeRedisStreamClient();
    const bus = makeBus(fakeRedis);
    await bus.ensureConsumerGroup();
    fakeRedis.entries.push({
      id: '1-1',
      fields: ['eventType', 'payment.settled'],
      consumer: null,
      deliveries: 0,
      idleMs: 0,
    });

    await expect(bus.consumeOnce('>')).resolves.toBe(1);
    expect(fakeRedis.acked).toEqual(['1-1']);
    expect(fakeRedis.deadLetters).toHaveLength(1);
    expect(fakeRedis.deadLetters[0]!.fields.join(' ')).toContain('Malformed');
  });

  it('falls back to in-memory delivery if Redis XADD fails', async () => {
    const fakeRedis = new FakeRedisStreamClient();
    fakeRedis.failXadd = true;
    const bus = makeBus(fakeRedis);

    const received: unknown[] = [];
    bus.subscribe('payment.settled', (payload) => {
      received.push(payload);
    });

    await expect(
      bus.publish('payment.settled', { paymentReference: 'pay_fallback' }),
    ).resolves.toBeUndefined();
    expect(received).toEqual([{ paymentReference: 'pay_fallback' }]);
  });

  it('durable publish ensures the consumer group before XADD', async () => {
    const fakeRedis = new FakeRedisStreamClient();
    const bus = makeBus(fakeRedis);
    await bus.publish(
      'SettlementFileReceived',
      { eventId: 'event-1' },
      { durable: true },
    );
    expect(fakeRedis.calls).toEqual(['xgroup', 'xadd']);
    expect(fakeRedis.entries).toHaveLength(1);
  });

  it('durable publish throws on XADD failure without in-process fallback', async () => {
    const fakeRedis = new FakeRedisStreamClient();
    fakeRedis.failXadd = true;
    const bus = makeBus(fakeRedis);
    const handler = jest.fn(async () => undefined);
    bus.subscribe('SettlementFileReceived', handler);
    await expect(
      bus.publish(
        'SettlementFileReceived',
        { eventId: 'event-1' },
        { durable: true },
      ),
    ).rejects.toThrow('redis unavailable');
    expect(handler).not.toHaveBeenCalled();
  });

  it('durable publish does not XADD when group creation fails', async () => {
    const fakeRedis = new FakeRedisStreamClient();
    fakeRedis.failXgroup = true;
    const bus = makeBus(fakeRedis);
    await expect(
      bus.publish(
        'SettlementFileReceived',
        { eventId: 'event-1' },
        { durable: true },
      ),
    ).rejects.toThrow('redis unavailable');
    expect(fakeRedis.calls).toEqual(['xgroup']);
    expect(fakeRedis.entries).toEqual([]);
  });

  it('start reports consumer-group failure while keeping recovery loop', async () => {
    const fakeRedis = new FakeRedisStreamClient();
    fakeRedis.failXgroup = true;
    const bus = makeBus(fakeRedis, { blockMs: 1 });
    await expect(bus.start()).rejects.toThrow('redis unavailable');
    await bus.stop();
  });

  it('consumer group creation times out instead of hanging startup', async () => {
    const fakeRedis = new FakeRedisStreamClient();
    fakeRedis.hangXgroup = true;
    const bus = makeBus(fakeRedis, { groupInitTimeoutMs: 5 });
    await expect(bus.ensureConsumerGroup()).rejects.toThrow(
      'Timed out creating Redis consumer group',
    );
  });

  it('selects InMemoryEventBus in test mode via createConfiguredEventBus', () => {
    const configured = createConfiguredEventBus();
    expect(configured).toBeInstanceOf(InMemoryEventBus);
  });

});
