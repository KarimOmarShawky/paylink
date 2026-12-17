import type { AuthenticatedUser } from '../../lib/auth/auth.middleware';
import { appEventBus, type EventBus } from '../../lib/events/event-bus';
import { CreateReconciliationReportDTO } from './reconciliation.dto';
import { SETTLEMENT_FILE_RECEIVED, type SettlementFileReceivedPayload } from './reconciliation.events';
import type { ReconciliationService } from './reconciliation.service';

export function registerReconciliationConsumer(
  service: ReconciliationService,
  bus: EventBus = appEventBus,
): () => void {
  return bus.subscribe<SettlementFileReceivedPayload>(
    SETTLEMENT_FILE_RECEIVED,
    async (payload) => {
      const parsed = CreateReconciliationReportDTO.safeParse(payload.settlement);
      if (!parsed.success) {
        throw new Error('Invalid settlement file event payload');
      }

      const uploadedBy: AuthenticatedUser = {
        id: payload.uploadedBy.id,
        role: payload.uploadedBy.role,
      };

      await service.createReport(uploadedBy, parsed.data, payload.eventId);
    },
  );
}
