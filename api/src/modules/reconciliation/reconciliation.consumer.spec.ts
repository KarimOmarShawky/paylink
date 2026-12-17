import { describe, expect, it, jest } from '@jest/globals';
import type { EventBus } from '../../lib/events/event-bus';
import { registerReconciliationConsumer } from './reconciliation.consumer';
import type { ReconciliationService } from './reconciliation.service';
import type { SettlementFileReceivedPayload } from './reconciliation.events';

describe('reconciliation event consumer', () => {
  let handler: ((payload: unknown) => Promise<void> | void) | undefined;

  function setup() {
    const bus = {
      subscribe: jest.fn(
        (_event: string, callback: (payload: unknown) => Promise<void> | void) => {
          handler = callback;
          return jest.fn();
        },
      ),
    } as unknown as EventBus;
    const service = {
      processSettlementEvent: jest.fn().mockResolvedValue({}),
    } as unknown as Pick<ReconciliationService, 'processSettlementEvent'>;
    registerReconciliationConsumer(service, bus);
    return service;
  }

  const validPayload: SettlementFileReceivedPayload = {
    eventId: '8d7e9e12-7f6a-4e51-9d7b-6a2f5b9a1234',
    uploadedBy: {
      id: '8d7e9e12-7f6a-4e51-9d7b-6a2f5b9a1234',
      role: 'support',
    },
    settlement: {
      billerCode: 'electroco',
      settlementDate: '2026-12-17',
      fileComplete: false,
      entries: [{ reference: 'PAY-001', amount: '100.00', status: 'paid' }],
    },
  };

  it('processes a valid settlement event', async () => {
    const service = setup();
    await handler!(validPayload);
    expect(service.processSettlementEvent).toHaveBeenCalledWith(validPayload);
  });

  it.each([
    ['invalid event ID', { ...validPayload, eventId: 'not-a-uuid' }],
    [
      'invalid uploader ID',
      { ...validPayload, uploadedBy: { id: 'support-1', role: 'support' } },
    ],
    [
      'non-staff uploader role',
      {
        ...validPayload,
        uploadedBy: { ...validPayload.uploadedBy, role: 'customer' },
      },
    ],
    [
      'invalid settlement date',
      {
        ...validPayload,
        settlement: { billerCode: 'electroco', settlementDate: '2026-02-30', entries: [] },
      },
    ],
    [
      'future settlement date',
      {
        ...validPayload,
        settlement: {
          billerCode: 'electroco',
          settlementDate: '2999-01-01',
          entries: [],
        },
      },
    ],
    [
      'missing billerCode',
      {
        ...validPayload,
        settlement: { settlementDate: '2026-12-17', entries: [] },
      },
    ],
    ['missing settlement', { ...validPayload, settlement: undefined }],
    ['extra forged field', { ...validPayload, actorId: validPayload.uploadedBy.id }],
  ])('rejects %s before processing', async (_name, payload) => {
    const service = setup();
    await expect(handler!(payload)).rejects.toThrow(
      'Invalid settlement file event payload',
    );
    expect(service.processSettlementEvent).not.toHaveBeenCalled();
  });
});
