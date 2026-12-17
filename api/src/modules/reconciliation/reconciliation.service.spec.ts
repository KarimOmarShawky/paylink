import { describe, expect, it, jest } from '@jest/globals';
import type { Database } from '../../lib/db';
import { ReconciliationService } from './reconciliation.service';
import type { ReconciliationRepository } from './reconciliation.repo';

describe('ReconciliationService event idempotency', () => {
  const authUser = { id: '8d7e9e12-7f6a-4e51-9d7b-6a2f5b9a1234', role: 'support' };
  const eventId = '7d7e9e12-7f6a-4e51-9d7b-6a2f5b9a1234';
  const data = { settlementDate: '2026-12-17', entries: [{ reference: 'PAY-001', amount: '100.00', status: 'paid' as const }] };
  const report = { id: '9d7e9e12-7f6a-4e51-9d7b-6a2f5b9a1234', biller_code: null, settlement_date: '2026-12-17', created_by: authUser.id, settlement_count: 1, matched_count: 0, difference_count: 1, created_at: new Date('2026-12-17T10:00:00Z') };

  function setup(alreadyProcessed: boolean) {
    const repository = {
      listPaymentsForReport: jest.fn().mockResolvedValue([]),
      markEventProcessed: jest.fn().mockResolvedValue(!alreadyProcessed),
      createReport: jest.fn().mockResolvedValue(report),
    };
    const database = { transaction: async (work: (client: any) => Promise<any>) => work({}) };
    const service = new ReconciliationService(repository as unknown as ReconciliationRepository, database as unknown as Pick<Database, 'transaction'>);
    return { service, repository };
  }

  it('does not create a second report for an already processed event', async () => {
    const { service, repository } = setup(true);
    const result = await service.createReport(authUser, data, eventId);
    expect(result).toBeNull();
    expect(repository.markEventProcessed).toHaveBeenCalledWith({}, eventId);
    expect(repository.createReport).not.toHaveBeenCalled();
  });

  it('creates a report when the event is processed for the first time', async () => {
    const { service, repository } = setup(false);
    const result = await service.createReport(authUser, data, eventId);
    expect(result?.id).toBe(report.id);
    expect(repository.markEventProcessed).toHaveBeenCalledWith({}, eventId);
    expect(repository.createReport).toHaveBeenCalledTimes(1);
  });
});
