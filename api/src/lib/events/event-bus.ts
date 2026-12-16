import type Redis from 'ioredis';
import { cacheProvider } from '../cache/init';
import { env } from '../config/env';
import { logger } from '../logger/logger';

export type EventHandler<T = unknown> = (payload: T) => Promise<void> | void;

export interface EventBus {
  publish<T>(eventType: string, payload: T): Promise<void>;
  subscribe<T>(eventType: string, handler: EventHandler<T>): () => void;
  start(): Promise<void>;
  stop(): Promise<void>;
}

export type StreamEntry = [id: string, fields: string[] | null];
export type StreamReadResponse = [key: string, items: StreamEntry[]][] | null;

export interface RedisStreamClient {
  xadd(key: string, id: string, ...args: string[]): Promise<string | null>;
  xgroup(
    subcommand: 'CREATE',
    key: string,
    group: string,
    id: string,
    mkstream: 'MKSTREAM',
  ): Promise<unknown>;
  xreadgroup(
    groupToken: 'GROUP',
    group: string,
    consumer: string,
    countToken: 'COUNT',
    count: number,
    blockToken: 'BLOCK',
    blockMs: number,
    streamsToken: 'STREAMS',
    key: string,
    id: string,
  ): Promise<StreamReadResponse>;
  xack(key: string, group: string, ...ids: string[]): Promise<number>;
  duplicate?(): RedisStreamClient;
  disconnect?(): void;
  quit?(): Promise<unknown>;
}

export interface RedisStreamEventBusOptions {
  streamKey: string;
  consumerGroup: string;
  consumerName: string;
  blockMs?: number;
  batchSize?: number;
  fallbackOnPublishError?: boolean;
}

class HandlerRegistry {
  private readonly handlers = new Map<string, Set<EventHandler<unknown>>>();

  subscribe<T>(eventType: string, handler: EventHandler<T>): () => void {
    let set = this.handlers.get(eventType);
    if (!set) {
      set = new Set();
      this.handlers.set(eventType, set);
    }

    const wrapped = handler as EventHandler<unknown>;
    set.add(wrapped);

    return () => {
      const current = this.handlers.get(eventType);
      if (!current) return;
      current.delete(wrapped);
      if (current.size === 0) {
        this.handlers.delete(eventType);
      }
    };
  }

  count(eventType?: string): number {
    if (eventType) {
      return this.handlers.get(eventType)?.size ?? 0;
    }

    let total = 0;
    for (const set of this.handlers.values()) {
      total += set.size;
    }
    return total;
  }

  async dispatch(eventType: string, payload: unknown): Promise<void> {
    const subscribers = [...(this.handlers.get(eventType) ?? [])];
    if (subscribers.length === 0) {
      return;
    }

    const results = await Promise.allSettled(
      subscribers.map((handler) => Promise.resolve(handler(payload))),
    );

    for (const result of results) {
      if (result.status === 'rejected') {
        logger.error('Event bus subscriber failed', {
          eventType,
          error:
            result.reason instanceof Error
              ? result.reason.message
              : String(result.reason),
        });
      }
    }
  }
}

/**
 * In-memory EventBus used in Jest tests and when EVENT_BUS_DRIVER=memory.
 * Subscriber failures are isolated and never thrown back to publishers.
 */
export class InMemoryEventBus implements EventBus {
  private readonly registry = new HandlerRegistry();

  subscribe<T>(eventType: string, handler: EventHandler<T>): () => void {
    return this.registry.subscribe(eventType, handler);
  }

  subscriberCount(eventType?: string): number {
    return this.registry.count(eventType);
  }

  async publish<T>(eventType: string, payload: T): Promise<void> {
    await this.registry.dispatch(eventType, payload);
  }

  async start(): Promise<void> {
    // No background loop needed for in-memory delivery.
  }

  async stop(): Promise<void> {
    // Nothing to close.
  }
}

function parseStreamFields(fields: string[] | null): Record<string, string> {
  const parsed: Record<string, string> = {};
  if (!fields) {
    return parsed;
  }

  for (let i = 0; i + 1 < fields.length; i += 2) {
    const key = fields[i];
    const value = fields[i + 1];
    if (key !== undefined && value !== undefined) {
      parsed[key] = value;
    }
  }

  return parsed;
}

function isBusyGroupError(err: unknown): boolean {
  return err instanceof Error && err.message.includes('BUSYGROUP');
}

/**
 * Redis Streams EventBus / Broker (ADR-002).
 *
 * Publishers append events with XADD; a background consumer group reads
 * via XREADGROUP and acknowledges processed entries with XACK. If Redis is
 * temporarily unreachable on publish, it falls back to in-process dispatch
 * so critical payment flows and notifications remain resilient.
 */
export class RedisStreamEventBus implements EventBus {
  private readonly registry = new HandlerRegistry();
  private readonly blockMs: number;
  private readonly batchSize: number;
  private readonly fallbackOnPublishError: boolean;
  private consumerClient: RedisStreamClient | null = null;
  private loopPromise: Promise<void> | null = null;
  private running = false;

  constructor(
    private readonly client: RedisStreamClient,
    private readonly options: RedisStreamEventBusOptions,
  ) {
    this.blockMs = options.blockMs ?? 2000;
    this.batchSize = options.batchSize ?? 20;
    this.fallbackOnPublishError = options.fallbackOnPublishError ?? true;
  }

  subscribe<T>(eventType: string, handler: EventHandler<T>): () => void {
    return this.registry.subscribe(eventType, handler);
  }

  subscriberCount(eventType?: string): number {
    return this.registry.count(eventType);
  }

  async ensureConsumerGroup(
    streamClient: RedisStreamClient = this.client,
  ): Promise<void> {
    try {
      await streamClient.xgroup(
        'CREATE',
        this.options.streamKey,
        this.options.consumerGroup,
        '0',
        'MKSTREAM',
      );
    } catch (err) {
      if (!isBusyGroupError(err)) {
        throw err;
      }
    }
  }

  async publish<T>(eventType: string, payload: T): Promise<void> {
    try {
      const serialized = JSON.stringify({
        eventType,
        payload,
        publishedAt: new Date().toISOString(),
      });

      await this.client.xadd(
        this.options.streamKey,
        '*',
        'eventType',
        eventType,
        'payload',
        serialized,
      );
    } catch (err) {
      logger.error('Failed to publish event to Redis Stream', {
        streamKey: this.options.streamKey,
        eventType,
        error: err instanceof Error ? err.message : String(err),
      });

      if (this.fallbackOnPublishError) {
        await this.registry.dispatch(eventType, payload);
      }
    }
  }

  async consumeOnce(
    readId: '>' | '0' = '>',
    streamClient: RedisStreamClient = this.consumerClient ?? this.client,
  ): Promise<number> {
    const response = await streamClient.xreadgroup(
      'GROUP',
      this.options.consumerGroup,
      this.options.consumerName,
      'COUNT',
      this.batchSize,
      'BLOCK',
      this.blockMs,
      'STREAMS',
      this.options.streamKey,
      readId,
    );

    if (!response || response.length === 0) {
      return 0;
    }

    let processed = 0;
    for (const [, entries] of response) {
      for (const [messageId, rawFields] of entries) {
        await this.processEntry(streamClient, messageId, rawFields);
        processed += 1;
      }
    }

    return processed;
  }

  private async processEntry(
    streamClient: RedisStreamClient,
    messageId: string,
    rawFields: string[] | null,
  ): Promise<void> {
    const fields = parseStreamFields(rawFields);
    const eventType = fields.eventType;
    const rawPayload = fields.payload;

    if (!eventType || !rawPayload) {
      logger.error('Malformed Redis Stream event entry acknowledged and skipped', {
        streamKey: this.options.streamKey,
        messageId,
      });
      await streamClient.xack(
        this.options.streamKey,
        this.options.consumerGroup,
        messageId,
      );
      return;
    }

    try {
      const envelope = JSON.parse(rawPayload) as { payload?: unknown };
      const payload =
        envelope && typeof envelope === 'object' && 'payload' in envelope
          ? envelope.payload
          : envelope;

      await this.registry.dispatch(eventType, payload);
    } catch (err) {
      logger.error('Failed to process Redis Stream event entry', {
        streamKey: this.options.streamKey,
        messageId,
        eventType,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      await streamClient.xack(
        this.options.streamKey,
        this.options.consumerGroup,
        messageId,
      );
    }
  }

  async start(): Promise<void> {
    if (this.running) {
      return;
    }

    this.running = true;
    const reader = this.client.duplicate ? this.client.duplicate() : this.client;
    this.consumerClient = reader;

    try {
      await this.ensureConsumerGroup(reader);
    } catch (err) {
      logger.error('Failed to initialize Redis Stream consumer group', {
        streamKey: this.options.streamKey,
        consumerGroup: this.options.consumerGroup,
        error: err instanceof Error ? err.message : String(err),
      });
    }

    this.loopPromise = this.runConsumerLoop(reader);
  }

  private async runConsumerLoop(reader: RedisStreamClient): Promise<void> {
    let readId: '0' | '>' = '0';

    while (this.running) {
      try {
        const count = await this.consumeOnce(readId, reader);
        if (readId === '0' && count === 0) {
          readId = '>';
        }
      } catch (err) {
        if (!this.running) {
          break;
        }
        const message = err instanceof Error ? err.message : String(err);
        if (message.includes('NOGROUP')) {
          await this.ensureConsumerGroup(reader).catch(() => undefined);
        } else {
          logger.error('Redis Stream consumer read failed', {
            streamKey: this.options.streamKey,
            consumerGroup: this.options.consumerGroup,
            error: message,
          });
        }
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 500);
          timer.unref();
        });
      }
    }
  }

  async stop(): Promise<void> {
    if (!this.running) {
      return;
    }

    this.running = false;
    const reader = this.consumerClient;
    this.consumerClient = null;

    if (reader && reader !== this.client) {
      if (reader.disconnect) {
        reader.disconnect();
      } else if (reader.quit) {
        await reader.quit().catch(() => undefined);
      }
    }

    if (this.loopPromise) {
      await this.loopPromise.catch(() => undefined);
      this.loopPromise = null;
    }
  }
}

export function createRedisStreamEventBus(
  redisClient: Redis = cacheProvider.client,
): RedisStreamEventBus {
  return new RedisStreamEventBus(redisClient as unknown as RedisStreamClient, {
    streamKey: env.eventBus.streamKey,
    consumerGroup: env.eventBus.consumerGroup,
    consumerName: env.eventBus.consumerName,
    blockMs: env.eventBus.blockMs,
    batchSize: env.eventBus.batchSize,
  });
}

export function createConfiguredEventBus(): EventBus {
  if (env.eventBus.driver === 'memory') {
    return new InMemoryEventBus();
  }
  return createRedisStreamEventBus();
}

export const appEventBus: EventBus = createConfiguredEventBus();
