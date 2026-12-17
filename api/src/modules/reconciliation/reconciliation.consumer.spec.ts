import { describe, expect, it, jest } from '@jest/globals';
import type { EventBus } from '../../lib/events/event-bus';
import { registerReconciliationConsumer } from './reconciliation.consumer';
import type { ReconciliationService } from './reconciliation.service';
import type { SettlementFileReceivedPayload } from './reconciliation.events';

describe('reconciliation event consumer', () => {
  let handler: ((payload: SettlementFileReceivedPayload) => Promise<void> | void) | undefined;

  function setup() {
    const bus = {
      subscribe: jest.fn((_event: string, callback: (payload: SettlementFileReceivedPayload) => Promise<void> | void) => {
        handler = callback;
        return jest.fn();
      }),
    } as unknown as EventBus;

    const service = {
      createReport: jest.fn().mockResolvedValue({}),
    } as unknown as ReconciliationService;

    registerReconciliationConsumer(service, bus);
    return service;
  }

  it('processes a valid settlement event using the real uploader identity and event ID', async () => {
    const service = setup();
    const payload: SettlementFileReceivedPayload = {
      eventId: '8d7e9e12-7f6a-4e51-9d7b-6a2f5b9a1234',
      uploadedBy: { id: '8d7e9e12-7f6a-4e51-9d7b-6a2f5b9a1234', role: 'support' },
      settlement: {
        settlementDate: '2026-12-17',
        entries: [{ reference: 'PAY-001', amount: '100.00', status: 'paid' }],
      },
    };

    await handler!(payload);
    expect(service.createReport).toHaveBeenCalledWith(
      { id: payload.uploadedBy.id, role: 'support' },
      payload.settlement,
      payload.eventId,
    );
  });

  it('rejects an invalid settlement payload', async () => {
    const service = setup();
    const payload = {
      eventId: '8d7e9e12-7f6a-4e51-9d7b-6a2f5b9a1234',
      uploadedBy: { id: '8d7e9e12-7f6a-4e51-9d7b-6a2f5b9a1234', role: 'support' },
      settlement: { settlementDate: 'invalid', entries: [] },
    } as unknown as SettlementFileReceivedPayload;

    await expect(handler!(payload)).rejects.toThrow('Invalid settlement file event payload');
    expect(service.createReport).not.toHaveBeenCalled();
  });
});
