import { appEventBus, type EventBus } from '../../lib/events/event-bus';
import {
  SETTLEMENT_FILE_RECEIVED,
  SettlementFileReceivedPayloadDTO,
} from './reconciliation.events';
import type { ReconciliationService } from './reconciliation.service';

export function registerReconciliationConsumer(
  service: Pick<ReconciliationService, 'processSettlementEvent'>,
  bus: EventBus = appEventBus,
): () => void {
  return bus.subscribe<unknown>(
    SETTLEMENT_FILE_RECEIVED,
    async (payload) => {
      const parsed = SettlementFileReceivedPayloadDTO.safeParse(payload);
      if (!parsed.success) {
        // Throwing leaves the Redis entry pending; after the bounded
        // delivery attempts it is dead-lettered by the event bus.
        throw new Error('Invalid settlement file event payload');
      }
      await service.processSettlementEvent(parsed.data);
    },
  );
}
