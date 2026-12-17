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
    billerCode: 'electroco',
    settlementDate: '2026-12-17',
    fileComplete: false,
    entries: [
      { reference: 'PAY-001', amount: '100.00', status: 'paid' as const },
    ],
  };
  const report = {
    id: '9d7e9e12-7f6a-4e51-9d7b-6a2f5b9a1234',
    biller_code: 'electroco',
    settlement_date: '2026-12-17',
    created_by: authUser.id,
    settlement_count: 1,
    matched_count: 0,
    resolved_count: 0,
    difference_count: 1,
    source_event_id: eventId,
    created_at: new Date('2026-12-17T10:00:00Z'),
  };
  const recordedEvent = {
    event_id: eventId,
    uploaded_by: authUser.id,
    uploaded_by_role: 'support' as const,
    settlement: data,
    file_fingerprint: 'fingerprint-1',
    received_at: new Date('2026-12-17T10:00:00Z'),
    published_at: null,
    publish_attempts: 0,
    next_publish_attempt_at: null,
    publish_dead_at: null,
    last_publish_error: null,
  };

  function setup(options: {
    alreadyProcessed?: boolean;
    inserted?: boolean;
    recorded?: typeof recordedEvent | null;
    publishFails?: boolean;
    payments?: unknown[];
    existingReport?: unknown;
    billerExists?: boolean;
    byFingerprint?: unknown;
    notifyFails?: boolean;
  } = {}) {
    const repository = {
      listPaymentsForReport: jest.fn().mockResolvedValue(options.payments ?? []),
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
      findSettlementEventByFingerprint: jest
        .fn()
        .mockResolvedValue(options.byFingerprint ?? null),
      resetDeadSettlementEvent: jest.fn().mockResolvedValue(undefined),
      markExhaustedSettlementEventsDead: jest.fn().mockResolvedValue(0),
      markSettlementEventPublished: jest.fn().mockResolvedValue(undefined),
      recordSettlementPublishFailure: jest.fn().mockResolvedValue(undefined),
      findReportBySourceEvent: jest
        .fn()
        .mockResolvedValue(options.existingReport ?? null),
      claimSettlementEventsForPublish: jest.fn().mockResolvedValue([]),
      recordResolutions: jest.fn().mockResolvedValue(undefined),
      listUnnotifiedResolutions: jest.fn().mockResolvedValue([]),
      listAllUnnotifiedResolutions: jest.fn().mockResolvedValue([]),
      markResolutionNotified: jest.fn().mockResolvedValue(undefined),
    };
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const resolver = {
      resolveUnknownInTransaction: jest.fn().mockResolvedValue({
        payment: {
          reference: 'PAY-001',
          amount: '100.00',
          status: 'completed',
        },
        settledNow: true,
        alreadyFinal: false,
        outcomeMatches: true,
        blockedReason: null,
      }),
      notifyReconciliationSettled: options.notifyFails
        ? jest.fn().mockRejectedValue(new Error('redis down'))
        : jest.fn().mockResolvedValue(undefined),
      notifyReconciliationSettledByReference: options.notifyFails
        ? jest.fn().mockRejectedValue(new Error('redis down'))
        : jest.fn().mockResolvedValue(undefined),
    };
    const publish = options.publishFails
      ? jest.fn().mockRejectedValue(new Error('redis down'))
      : jest.fn().mockResolvedValue(undefined);
    const client = { query: jest.fn().mockResolvedValue({}) };
    const database = {
      transaction: async (work: (client: unknown) => Promise<unknown>) =>
        work(client),
    };
    const service = new ReconciliationService(
      repository as unknown as ReconciliationRepository,
      database as unknown as Pick<Database, 'transaction'>,
      audit as never,
      publish,
      {
        resolver: resolver as never,
        billerExists: async () => options.billerExists ?? true,
      },
    );
    return { service, repository, publish, audit, resolver, client };
  }

  it('records the settlement file before publishing the event', async () => {
    const { service, repository, publish, audit } = setup();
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
      300,
    );
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({ query: expect.any(Function) }),
      expect.objectContaining({
        actorId: authUser.id,
        actorRole: 'support',
        action: 'reconciliation.settlement_file_received',
        entityType: 'reconciliation_settlement_file',
        entityReference: eventId,
      }),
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
    expect(repository.recordSettlementPublishFailure).toHaveBeenCalledWith(
      eventId,
      60,
      true,
      10,
      'redis down',
    );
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
    expect(repository.markEventProcessed).toHaveBeenCalledWith(
      expect.objectContaining({ query: expect.any(Function) }),
      eventId,
    );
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
    expect(repository.markEventProcessed).toHaveBeenCalledWith(
      expect.objectContaining({ query: expect.any(Function) }),
      eventId,
    );
    expect(repository.createReport).toHaveBeenCalledTimes(1);
  });

  it('resolves Unknown paid through Payment Processing and notifies after report creation', async () => {
    const { service, repository, resolver } = setup({
      payments: [
        {
          reference: 'PAY-001',
          amount: '100.00',
          status: 'unknown',
          biller_code: 'electroco',
        },
      ],
    });
    const result = await service.processSettlementEvent({
      eventId,
      uploadedBy: { id: authUser.id, role: 'support' },
      settlement: data,
    });
    expect(result?.id).toBe(report.id);
    expect(resolver.resolveUnknownInTransaction).toHaveBeenCalledWith(
      expect.objectContaining({ query: expect.any(Function) }),
      { id: authUser.id, role: 'support' },
      'PAY-001',
      'completed',
      expect.objectContaining({ billerCode: 'electroco', amount: '100.00' }),
    );
    expect(repository.createReport).toHaveBeenCalledWith(
      expect.objectContaining({ query: expect.any(Function) }),
      expect.objectContaining({
        billerCode: 'electroco',
        resolvedCount: 1,
        sourceEventId: eventId,
        differences: [],
      }),
    );
    expect(resolver.notifyReconciliationSettled).toHaveBeenCalledTimes(1);
    expect(repository.recordResolutions).toHaveBeenCalledWith(
      expect.objectContaining({ query: expect.any(Function) }),
      expect.objectContaining({
        eventId,
        resolutions: [{ reference: 'PAY-001', outcome: 'completed' }],
      }),
    );
    expect(repository.markResolutionNotified).toHaveBeenCalledWith(
      eventId,
      'PAY-001',
    );
  });

  it('direct report creation is idempotent by source event', async () => {
    const existingReport = { report, items: [] };
    const { service, repository } = setup({
      inserted: false,
      existingReport,
    });
    const result = await service.createReportDirect(authUser, data, eventId);
    expect(result.duplicate).toBe(true);
    expect(result.report.id).toBe(report.id);
    expect(repository.createReport).not.toHaveBeenCalled();
  });

  it('outbox relay republishes claimed intake and marks XADD success', async () => {
    const { service, repository, publish } = setup();
    repository.claimSettlementEventsForPublish.mockResolvedValue([
      recordedEvent,
    ]);
    const result = await service.publishPendingSettlementEvents();
    expect(result).toEqual({ claimed: 1, published: 1, failed: 0 });
    expect(publish).toHaveBeenCalledWith({
      eventId,
      uploadedBy: { id: authUser.id, role: 'support' },
      settlement: data,
    });
    expect(repository.markSettlementEventPublished).toHaveBeenCalledWith(
      eventId,
      300,
    );
  });

  it('outbox relay records backoff when Redis publish fails', async () => {
    const { service, repository } = setup({ publishFails: true });
    repository.claimSettlementEventsForPublish.mockResolvedValue([
      { ...recordedEvent, publish_attempts: 2 },
    ]);
    const result = await service.publishPendingSettlementEvents();
    expect(result).toEqual({ claimed: 1, published: 0, failed: 1 });
    expect(repository.recordSettlementPublishFailure).toHaveBeenCalledWith(
      eventId,
      240,
      false,
      10,
      'redis down',
    );
  });

  it('rejects an unknown billerCode before recording intake', async () => {
    const { service, repository, publish } = setup({ billerExists: false });
    await expect(
      service.receiveSettlementFile(authUser, data, eventId),
    ).rejects.toMatchObject({ statusCode: 422 });
    expect(repository.recordSettlementEvent).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it('duplicate event recovers unnotified resolution notifications', async () => {
    const { service, repository, resolver } = setup({
      alreadyProcessed: true,
    });
    repository.listUnnotifiedResolutions.mockResolvedValue([
      { reference: 'PAY-001', outcome: 'completed' },
    ]);
    const result = await service.processSettlementEvent({
      eventId,
      uploadedBy: { id: authUser.id, role: 'support' },
      settlement: data,
    });
    expect(result).toBeNull();
    expect(
      resolver.notifyReconciliationSettledByReference,
    ).toHaveBeenCalledWith('PAY-001');
    expect(repository.markResolutionNotified).toHaveBeenCalledWith(
      eventId,
      'PAY-001',
    );
  });


  it('same file under a different key returns the original intake', async () => {
    const otherKey = '5d7e9e12-7f6a-4e51-9d7b-6a2f5b9a1234';
    const { service, publish } = setup({
      inserted: false,
      recorded: null,
      byFingerprint: recordedEvent,
      existingReport: { report, items: [] },
    });
    const result = await service.receiveSettlementFile(
      authUser,
      data,
      otherKey,
    );
    expect(result).toEqual({
      eventId,
      status: 'accepted',
      duplicate: true,
    });
    expect(publish).not.toHaveBeenCalled();
  });

  it('does not mark a resolution notified when durable publish fails', async () => {
    const { service, repository } = setup({
      notifyFails: true,
      payments: [
        {
          reference: 'PAY-001',
          amount: '100.00',
          status: 'unknown',
          biller_code: 'electroco',
        },
      ],
    });
    const result = await service.processSettlementEvent({
      eventId,
      uploadedBy: { id: authUser.id, role: 'support' },
      settlement: data,
    });
    expect(result?.id).toBe(report.id);
    expect(repository.markResolutionNotified).not.toHaveBeenCalled();
  });

  it('recovery sweep retries unnotified resolutions and marks only success', async () => {
    const failing = setup({ notifyFails: true });
    failing.repository.listAllUnnotifiedResolutions.mockResolvedValue([
      { event_id: eventId, reference: 'PAY-001', outcome: 'completed' },
    ]);
    await expect(
      failing.service.recoverPendingResolutionNotifications(),
    ).resolves.toEqual({ pending: 1, notified: 0, failed: 1 });
    expect(
      failing.repository.markResolutionNotified,
    ).not.toHaveBeenCalled();

    const ok = setup();
    ok.repository.listAllUnnotifiedResolutions.mockResolvedValue([
      { event_id: eventId, reference: 'PAY-001', outcome: 'completed' },
    ]);
    await expect(
      ok.service.recoverPendingResolutionNotifications(),
    ).resolves.toEqual({ pending: 1, notified: 1, failed: 0 });
    expect(ok.repository.markResolutionNotified).toHaveBeenCalledWith(
      eventId,
      'PAY-001',
    );
  });

  it('missing Unknown is not resolved from an unattested file', async () => {
    const { service, repository, resolver } = setup({
      payments: [
        {
          reference: 'PAY-404',
          amount: '100.00',
          status: 'unknown',
          biller_code: 'electroco',
        },
      ],
    });
    await service.processSettlementEvent({
      eventId,
      uploadedBy: { id: authUser.id, role: 'support' },
      settlement: data,
    });
    expect(resolver.resolveUnknownInTransaction).not.toHaveBeenCalled();
    expect(repository.createReport).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        resolvedCount: 0,
        differences: expect.arrayContaining([
          expect.objectContaining({
            reference: 'PAY-404',
            differenceType: 'missing_from_settlement',
          }),
        ]),
      }),
    );
  });

});
