import type Redis from 'ioredis';
import { cacheProvider } from '../cache/init';
import { env } from '../config/env';
import { logger } from '../logger/logger';

export type EventHandler<T = unknown> = (payload: T) => Promise<void> | void;

export interface PublishOptions {
  // Durable publishes must reach the broker: the consumer group is
  // created before XADD and a broker failure is thrown to the caller
  // instead of being hidden by in-process fallback dispatch.
  durable?: boolean;
}

export interface EventBus {
  publish<T>(
    eventType: string,
    payload: T,
    options?: PublishOptions,
  ): Promise<void>;
  subscribe<T>(eventType: string, handler: EventHandler<T>): () => void;
  start(): Promise<void>;
  stop(): Promise<void>;
}

export type StreamEntry = [id: string, fields: string[] | null];
export type StreamReadResponse = [key: string, items: StreamEntry[]][] | null;
export type StreamPendingEntry = [
  id: string,
  consumer: string,
  idleMs: number,
  deliveryCount: number,
];
export type StreamAutoClaimResponse = [
  nextCursor: string,
  entries: StreamEntry[],
  deletedIds?: string[],
];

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
  xpending(
    key: string,
    group: string,
    start: string,
    end: string,
    count: number,
    consumer?: string,
  ): Promise<StreamPendingEntry[]>;
  xautoclaim(
    key: string,
    group: string,
    consumer: string,
    minIdleMs: number,
    start: string,
    countToken: 'COUNT',
    count: number,
  ): Promise<StreamAutoClaimResponse>;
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
  pendingMinIdleMs?: number;
  pendingClaimIntervalMs?: number;
  maxDeliveryAttempts?: number;
  deadLetterStreamKey?: string;
  fallbackOnPublishError?: boolean;
  groupInitTimeoutMs?: number;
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

    const failures = results.filter(
      (result): result is PromiseRejectedResult =>
        result.status === 'rejected',
    );
    for (const result of failures) {
      logger.error('Event bus subscriber failed', {
        eventType,
        error:
          result.reason instanceof Error
            ? result.reason.message
            : String(result.reason),
      });
    }
    if (failures.length > 0) {
      // Callers that need at-least-once delivery (the Redis consumer) must
      // see the failure so they do not ACK. Publish-side callers that must
      // never fail a payment already catch at their boundary.
      throw new Error(
        `${failures.length} event subscriber(s) failed for ${eventType}`,
        { cause: failures[0]?.reason },
      );
    }
  }
}

/**
 * In-memory EventBus used in Jest tests and when EVENT_BUS_DRIVER=memory.
 * Every subscriber runs even if another fails; the failure is then thrown
 * so delivery-owning callers can retry instead of silently dropping it.
 */
export class InMemoryEventBus implements EventBus {
  private readonly registry = new HandlerRegistry();

  subscribe<T>(eventType: string, handler: EventHandler<T>): () => void {
    return this.registry.subscribe(eventType, handler);
  }

  subscriberCount(eventType?: string): number {
    return this.registry.count(eventType);
  }

  async publish<T>(
    eventType: string,
    payload: T,
    _options?: PublishOptions,
  ): Promise<void> {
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

function errorMessage(err: unknown): string {
  if (err instanceof Error) {
    const cause = (err as Error & { cause?: unknown }).cause;
    return cause ? `${err.message}: ${errorMessage(cause)}` : err.message;
  }
  return String(err);
}

function isBusyGroupError(err: unknown): boolean {
  return err instanceof Error && err.message.includes('BUSYGROUP');
}

/**
 * Redis Streams EventBus / Broker (ADR-002).
 *
 * Publishers append events with XADD; a background consumer group reads
 * via XREADGROUP and acknowledges an entry only after dispatch succeeds
 * (or after it is safely dead-lettered). Failed entries stay pending and
 * are recovered with XAUTOCLAIM after an idle timeout; entries that keep
 * failing are moved to a dead-letter stream after a bounded number of
 * deliveries. If Redis is temporarily unreachable on publish, it falls
 * back to in-process dispatch so payment flows remain resilient.
 */
export class RedisStreamEventBus implements EventBus {
  private readonly registry = new HandlerRegistry();
  private readonly blockMs: number;
  private readonly batchSize: number;
  private readonly pendingMinIdleMs: number;
  private readonly pendingClaimIntervalMs: number;
  private readonly maxDeliveryAttempts: number;
  private readonly deadLetterStreamKey: string;
  private readonly fallbackOnPublishError: boolean;
  private readonly groupInitTimeoutMs: number;
  private consumerClient: RedisStreamClient | null = null;
  private loopPromise: Promise<void> | null = null;
  private running = false;
  private pendingCursor = '0-0';
  private lastPendingClaimAt = 0;

  constructor(
    private readonly client: RedisStreamClient,
    private readonly options: RedisStreamEventBusOptions,
  ) {
    this.blockMs = options.blockMs ?? 2000;
    this.batchSize = options.batchSize ?? 20;
    this.pendingMinIdleMs = options.pendingMinIdleMs ?? 30_000;
    this.pendingClaimIntervalMs =
      options.pendingClaimIntervalMs ??
      Math.max(100, Math.min(this.pendingMinIdleMs, 5_000));
    this.maxDeliveryAttempts = Math.max(
      1,
      options.maxDeliveryAttempts ?? 5,
    );
    this.deadLetterStreamKey =
      options.deadLetterStreamKey ?? `${options.streamKey}:dead-letter`;
    this.fallbackOnPublishError = options.fallbackOnPublishError ?? true;
    this.groupInitTimeoutMs = options.groupInitTimeoutMs ?? 5_000;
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
      let timer: NodeJS.Timeout | undefined;
      try {
        await Promise.race([
          streamClient.xgroup(
            'CREATE',
            this.options.streamKey,
            this.options.consumerGroup,
            // New groups start at the tail: old stream entries are not
            // replayed as fresh notifications. BUSYGROUP (existing
            // group) is ignored below, so pending entries survive.
            '$',
            'MKSTREAM',
          ),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(
              () =>
                reject(
                  new Error('Timed out creating Redis consumer group'),
                ),
              this.groupInitTimeoutMs,
            );
            timer.unref();
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    } catch (err) {
      if (!isBusyGroupError(err)) {
        throw err;
      }
    }
  }

  async publish<T>(
    eventType: string,
    payload: T,
    options?: PublishOptions,
  ): Promise<void> {
    try {
      if (options?.durable) {
        // A group created after XADD starts at '$' and would skip this
        // entry forever, so durable events create/confirm the group
        // before appending. BUSYGROUP is handled inside.
        await this.ensureConsumerGroup();
      }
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

      if (options?.durable) {
        // The caller owns a durable outbox/intake record and must know
        // the broker did not accept the event so it can retry/relay it.
        // In-process dispatch here would falsely mark it published.
        throw err;
      }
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

    let completed = 0;
    for (const [, entries] of response) {
      for (const [messageId, rawFields] of entries) {
        if (await this.processEntry(streamClient, messageId, rawFields)) {
          completed += 1;
        }
      }
    }

    return completed;
  }

  /**
   * Recover pending entries whose consumer died or whose processing
   * failed. XAUTOCLAIM only takes entries idle for at least
   * pendingMinIdleMs, so a live consumer is not stolen from mid-flight.
   * Returns how many claimed entries completed (ACKed or dead-lettered);
   * failures stay pending for a later claim.
   */
  async recoverPendingOnce(
    streamClient: RedisStreamClient = this.consumerClient ?? this.client,
  ): Promise<number> {
    const [nextCursor, entries, deletedIds] = await streamClient.xautoclaim(
      this.options.streamKey,
      this.options.consumerGroup,
      this.options.consumerName,
      this.pendingMinIdleMs,
      this.pendingCursor,
      'COUNT',
      this.batchSize,
    );
    this.pendingCursor = nextCursor || '0-0';
    this.lastPendingClaimAt = Date.now();

    let completed = 0;
    // Entries deleted from the stream while pending can never be
    // processed; ACK them so they do not stay pending forever.
    const deleted = (deletedIds ?? []).filter(Boolean);
    if (deleted.length > 0) {
      await streamClient.xack(
        this.options.streamKey,
        this.options.consumerGroup,
        ...deleted,
      );
      completed += deleted.length;
    }

    for (const [messageId, rawFields] of entries ?? []) {
      if (await this.processEntry(streamClient, messageId, rawFields)) {
        completed += 1;
      }
    }

    return completed;
  }

  private async deliveryCount(
    streamClient: RedisStreamClient,
    messageId: string,
  ): Promise<number> {
    try {
      const pending = await streamClient.xpending(
        this.options.streamKey,
        this.options.consumerGroup,
        messageId,
        messageId,
        1,
        this.options.consumerName,
      );
      return pending[0]?.[3] ?? 1;
    } catch {
      // If the count cannot be read, keep the entry pending rather than
      // dead-lettering on a guess.
      return 1;
    }
  }

  private async deadLetter(
    streamClient: RedisStreamClient,
    messageId: string,
    rawFields: string[] | null,
    reason: string,
    deliveryCount: number,
  ): Promise<boolean> {
    try {
      await streamClient.xadd(
        this.deadLetterStreamKey,
        '*',
        'originalStream',
        this.options.streamKey,
        'originalMessageId',
        messageId,
        'consumerGroup',
        this.options.consumerGroup,
        'deliveryCount',
        String(deliveryCount),
        'reason',
        reason,
        'fields',
        JSON.stringify(rawFields ?? []),
        'deadLetteredAt',
        new Date().toISOString(),
      );
    } catch (err) {
      logger.error('Failed to dead-letter Redis Stream event entry', {
        streamKey: this.options.streamKey,
        deadLetterStreamKey: this.deadLetterStreamKey,
        messageId,
        error: err instanceof Error ? err.message : String(err),
      });
      return false;
    }

    await streamClient.xack(
      this.options.streamKey,
      this.options.consumerGroup,
      messageId,
    );
    logger.error('Redis Stream event entry dead-lettered', {
      streamKey: this.options.streamKey,
      deadLetterStreamKey: this.deadLetterStreamKey,
      messageId,
      deliveryCount,
      reason,
    });
    return true;
  }

  /**
   * Returns true only when the entry is finished: dispatch succeeded and
   * was ACKed, or it was dead-lettered and ACKed. A processing failure
   * returns false and deliberately does not ACK, leaving the entry
   * pending for XAUTOCLAIM recovery.
   */
  private async processEntry(
    streamClient: RedisStreamClient,
    messageId: string,
    rawFields: string[] | null,
  ): Promise<boolean> {
    const fields = parseStreamFields(rawFields);
    const eventType = fields.eventType;
    const rawPayload = fields.payload;

    if (!eventType || !rawPayload) {
      return this.deadLetter(
        streamClient,
        messageId,
        rawFields,
        'Malformed Redis Stream event entry',
        await this.deliveryCount(streamClient, messageId),
      );
    }

    try {
      const envelope = JSON.parse(rawPayload) as { payload?: unknown };
      const payload =
        envelope && typeof envelope === 'object' && 'payload' in envelope
          ? envelope.payload
          : envelope;

      await this.registry.dispatch(eventType, payload);
    } catch (err) {
      const message = errorMessage(err);
      const deliveries = await this.deliveryCount(streamClient, messageId);
      logger.error('Failed to process Redis Stream event entry', {
        streamKey: this.options.streamKey,
        messageId,
        eventType,
        deliveryCount: deliveries,
        maxDeliveryAttempts: this.maxDeliveryAttempts,
        error: message,
      });
      if (deliveries >= this.maxDeliveryAttempts) {
        return this.deadLetter(
          streamClient,
          messageId,
          rawFields,
          message,
          deliveries,
        );
      }
      return false;
    }

    await streamClient.xack(
      this.options.streamKey,
      this.options.consumerGroup,
      messageId,
    );
    return true;
  }

  async start(): Promise<void> {
    if (this.running) {
      return;
    }

    this.running = true;
    const reader = this.client.duplicate ? this.client.duplicate() : this.client;
    this.consumerClient = reader;

    let groupError: unknown;
    try {
      await this.ensureConsumerGroup(reader);
    } catch (err) {
      groupError = err;
      logger.error('Failed to initialize Redis Stream consumer group', {
        streamKey: this.options.streamKey,
        consumerGroup: this.options.consumerGroup,
        error: err instanceof Error ? err.message : String(err),
      });
    }

    this.loopPromise = this.runConsumerLoop(reader);
    if (groupError) {
      // main.ts awaits start() before accepting HTTP traffic and logs
      // this failure; the loop keeps retrying NOGROUP recovery and
      // durable publishes re-ensure the group before XADD.
      throw groupError;
    }
  }

  private async runConsumerLoop(reader: RedisStreamClient): Promise<void> {
    while (this.running) {
      try {
        if (
          Date.now() - this.lastPendingClaimAt >=
          this.pendingClaimIntervalMs
        ) {
          await this.recoverPendingOnce(reader);
        }
        await this.consumeOnce('>', reader);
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
    pendingMinIdleMs: env.eventBus.pendingMinIdleMs,
    maxDeliveryAttempts: env.eventBus.maxDeliveryAttempts,
    deadLetterStreamKey: env.eventBus.deadLetterStreamKey,
  });
}

export function createConfiguredEventBus(): EventBus {
  if (env.eventBus.driver === 'memory') {
    return new InMemoryEventBus();
  }
  return createRedisStreamEventBus();
}

export const appEventBus: EventBus = createConfiguredEventBus();
