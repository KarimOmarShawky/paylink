import { z } from 'zod';
import { appEventBus, type EventBus } from '../../lib/events/event-bus';
import { CreateReconciliationReportDTO } from './reconciliation.dto';

export const SETTLEMENT_FILE_RECEIVED = 'SettlementFileReceived';

// The event is only trusted when it also exists in
// reconciliation_settlement_events with the same uploader and payload
// (see ReconciliationService.processSettlementEvent). The schema here
// rejects malformed events before any database or audit write.
export const SettlementFileReceivedPayloadDTO = z
  .object({
    eventId: z.string().uuid('eventId must be a UUID'),
    uploadedBy: z
      .object({
        id: z.string().uuid('uploadedBy.id must be a UUID'),
        role: z.enum(['support', 'admin']),
      })
      .strict(),
    settlement: CreateReconciliationReportDTO,
  })
  .strict();

export type SettlementFileReceivedPayload = z.infer<
  typeof SettlementFileReceivedPayloadDTO
>;

export async function publishSettlementFileReceived(
  payload: SettlementFileReceivedPayload,
  bus: EventBus = appEventBus,
): Promise<void> {
  const parsed = SettlementFileReceivedPayloadDTO.parse(payload);
  // Durable: consumer group is ensured before XADD and a Redis
  // failure throws instead of falling back to in-process dispatch,
  // so published_at can only mean the broker accepted the event.
  await bus.publish(SETTLEMENT_FILE_RECEIVED, parsed, { durable: true });
}
