import { describe, expect, it, jest } from '@jest/globals';
import type { Database } from '../../lib/db';
import { ReconciliationService } from './reconciliation.service';
import type { ReconciliationRepository } from './reconciliation.repo';

describe('ReconciliationService settlement events', () => {
  const authUser = {
    id: '8d7e9e12-7f6a-4e51-9d7b-6a2f5b9a1234',
    role: 'support',
  };
  const eventId = '7d7e9e12-7f6a-4e51-9d7b-6a2f5b9a1234';
  const data = {
    settlementDate: '2026-12-17',
    entries: [
      { reference: 'PAY-001', amount: '100.00', status: 'paid' as const },
    ],
  };
  const report = {
    id: '9d7e9e12-7f6a-4e51-9d7b-6a2f5b9a1234',
    biller_code: null,
    settlement_date: '2026-12-17',
    created_by: authUser.id,
    settlement_count: 1,
    matched_count: 0,
    difference_count: 1,
    created_at: new Date('2026-12-17T10:00:00Z'),
  };
  const recordedEvent = {
    event_id: eventId,
    uploaded_by: authUser.id,
    uploaded_by_role: 'support' as const,
    settlement: data,
    published_at: null,
  };

  function setup(options: {
    alreadyProcessed?: boolean;
    inserted?: boolean;
    recorded?: typeof recordedEvent | null;
    publishFails?: boolean;
  } = {}) {
    const repository = {
      listPaymentsForReport: jest.fn().mockResolvedValue([]),
      markEventProcessed: jest
        .fn()
        .mockResolvedValue(!options.alreadyProcessed),
      createReport: jest.fn().mockResolvedValue(report),
      recordSettlementEvent: jest
        .fn()
        .mockResolvedValue(options.inserted ?? true),
      findSettlementEvent: jest
        .fn()
        .mockResolvedValue(
          options.recorded === undefined ? recordedEvent : options.recorded,
        ),
      markSettlementEventPublished: jest.fn().mockResolvedValue(undefined),
    };
    const publish = options.publishFails
      ? jest.fn().mockRejectedValue(new Error('redis down'))
      : jest.fn().mockResolvedValue(undefined);
    const database = {
      transaction: async (work: (client: unknown) => Promise<unknown>) =>
        work({}),
    };
    const service = new ReconciliationService(
      repository as unknown as ReconciliationRepository,
      database as unknown as Pick<Database, 'transaction'>,
      undefined,
      publish,
    );
    return { service, repository, publish };
  }

  it('records the settlement file before publishing the event', async () => {
    const { service, repository, publish } = setup();
    const order: string[] = [];
    repository.recordSettlementEvent.mockImplementation(async () => {
      order.push('record');
      return true;
    });
    publish.mockImplementation(async () => {
      order.push('publish');
    });

    const result = await service.receiveSettlementFile(
      authUser,
      data,
      eventId,
    );

    expect(result).toEqual({ eventId, status: 'accepted', duplicate: false });
    expect(order).toEqual(['record', 'publish']);
    expect(publish).toHaveBeenCalledWith({
      eventId,
      uploadedBy: { id: authUser.id, role: 'support' },
      settlement: data,
    });
    expect(repository.markSettlementEventPublished).toHaveBeenCalledWith(
      eventId,
    );
  });

  it('republishes the same event on an idempotent retry', async () => {
    const { service, publish } = setup({ inserted: false });
    const result = await service.receiveSettlementFile(
      authUser,
      data,
      eventId,
    );
    expect(result.duplicate).toBe(true);
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it('rejects the same event ID with a different settlement file', async () => {
    const { service, publish } = setup({
      inserted: false,
      recorded: {
        ...recordedEvent,
        settlement: { ...data, settlementDate: '2026-12-16' },
      },
    });
    await expect(
      service.receiveSettlementFile(authUser, data, eventId),
    ).rejects.toMatchObject({ statusCode: 409 });
    expect(publish).not.toHaveBeenCalled();
  });

  it('keeps the recorded event retryable when publishing fails', async () => {
    const { service, repository } = setup({ publishFails: true });
    await expect(
      service.receiveSettlementFile(authUser, data, eventId),
    ).rejects.toMatchObject({ statusCode: 503 });
    expect(repository.recordSettlementEvent).toHaveBeenCalledTimes(1);
    expect(repository.markSettlementEventPublished).not.toHaveBeenCalled();
  });

  it('rejects a forged event that was never recorded', async () => {
    const { service, repository } = setup({ recorded: null });
    await expect(
      service.processSettlementEvent({
        eventId,
        uploadedBy: { id: authUser.id, role: 'support' },
        settlement: data,
      }),
    ).rejects.toThrow('Unrecorded or mismatched settlement file event');
    expect(repository.createReport).not.toHaveBeenCalled();
  });

  it('rejects an event whose uploader does not match the record', async () => {
    const { service, repository } = setup();
    await expect(
      service.processSettlementEvent({
        eventId,
        uploadedBy: {
          id: '6d7e9e12-7f6a-4e51-9d7b-6a2f5b9a1234',
          role: 'admin',
        },
        settlement: data,
      }),
    ).rejects.toThrow('Unrecorded or mismatched settlement file event');
    expect(repository.createReport).not.toHaveBeenCalled();
  });

  it('does not create a second report for an already processed event', async () => {
    const { service, repository } = setup({ alreadyProcessed: true });
    const result = await service.processSettlementEvent({
      eventId,
      uploadedBy: { id: authUser.id, role: 'support' },
      settlement: data,
    });
    expect(result).toBeNull();
    expect(repository.markEventProcessed).toHaveBeenCalledWith({}, eventId);
    expect(repository.createReport).not.toHaveBeenCalled();
  });

  it('creates a report when the recorded event is processed first', async () => {
    const { service, repository } = setup();
    const result = await service.processSettlementEvent({
      eventId,
      uploadedBy: { id: authUser.id, role: 'support' },
      settlement: data,
    });
    expect(result?.id).toBe(report.id);
    expect(repository.markEventProcessed).toHaveBeenCalledWith({}, eventId);
    expect(repository.createReport).toHaveBeenCalledTimes(1);
  });
});
