import { appEventBus } from '../../lib/events/event-bus';
import type { CreateReconciliationReportDTOType } from './reconciliation.dto';

export const SETTLEMENT_FILE_RECEIVED = 'SettlementFileReceived';

export interface SettlementFileReceivedPayload {
  eventId: string;
  uploadedBy: {
    id: string;
    role: 'support' | 'admin';
  };
  settlement: CreateReconciliationReportDTOType;
}

export async function publishSettlementFileReceived(
  payload: SettlementFileReceivedPayload,
 ): Promise<void> {
  await appEventBus.publish(SETTLEMENT_FILE_RECEIVED, payload);
}
