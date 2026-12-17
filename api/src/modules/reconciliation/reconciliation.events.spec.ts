import { describe, expect, it, jest } from '@jest/globals';
import { InMemoryEventBus } from '../../lib/events/event-bus';
import { registerReconciliationConsumer } from './reconciliation.consumer';
import {
  publishSettlementFileReceived,
  type SettlementFileReceivedPayload,
} from './reconciliation.events';
import type { ReconciliationService } from './reconciliation.service';

describe('settlement file producer to consumer', () => {
  it('delivers a published settlement event to the consumer', async () => {
    const bus = new InMemoryEventBus();
    const service = {
      processSettlementEvent: jest.fn().mockResolvedValue({}),
    } as unknown as Pick<ReconciliationService, 'processSettlementEvent'>;
    registerReconciliationConsumer(service, bus);

    const payload: SettlementFileReceivedPayload = {
      eventId: '8d7e9e12-7f6a-4e51-9d7b-6a2f5b9a1234',
      uploadedBy: {
        id: '8d7e9e12-7f6a-4e51-9d7b-6a2f5b9a1234',
        role: 'admin',
      },
      settlement: {
        billerCode: 'electroco',
        settlementDate: '2026-12-17',
      fileComplete: false,
        entries: [{ reference: 'PAY-001', amount: '100.00', status: 'paid' }],
      },
    };

    await publishSettlementFileReceived(payload, bus);
    expect(service.processSettlementEvent).toHaveBeenCalledWith(payload);
  });

  it('refuses to publish a malformed event', async () => {
    const bus = new InMemoryEventBus();
    await expect(
      publishSettlementFileReceived(
        {
          eventId: 'not-a-uuid',
          uploadedBy: { id: 'not-a-uuid', role: 'support' },
          settlement: { billerCode: 'electroco', settlementDate: '2026-12-17', entries: [] },
        } as SettlementFileReceivedPayload,
        bus,
      ),
    ).rejects.toThrow();
  });
});
