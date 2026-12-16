import { Pool } from 'pg';
import { AuditAction } from './audit.model';
import { AuditRepository } from './audit.repo';
import { AuditService } from './audit.service';

describe('AuditService (FR-25)', () => {
  it('records who, what and why through the caller transaction', async () => {
    const repository = new AuditRepository({} as Pool);
    const insert = jest
      .spyOn(repository, 'insert')
      .mockResolvedValue(undefined);
    const service = new AuditService(repository);
    const client = { query: jest.fn() };

    await service.record(client as never, {
      actorId: 'user-1',
      actorRole: 'customer',
      action: AuditAction.PaymentHeld,
      entityType: 'payment',
      entityReference: 'pay_1',
      amount: '352.50',
      reason: 'Funds held before calling the biller',
    });

    expect(insert).toHaveBeenCalledWith(
      client,
      expect.objectContaining({
        actorId: 'user-1',
        action: 'payment.held',
        amount: '352.50',
      }),
    );
  });

  it('rejects a non-decimal amount instead of logging bad money', async () => {
    const service = new AuditService(new AuditRepository({} as Pool));
    await expect(
      service.record({} as never, {
        actorId: null,
        actorRole: 'system',
        action: AuditAction.PaymentCharged,
        entityType: 'payment',
        entityReference: 'pay_1',
        amount: '1e3',
        reason: null,
      }),
    ).rejects.toThrow('valid decimal');
  });

  it('maps rows to the API shape for support lookup', async () => {
    const repository = new AuditRepository({} as Pool);
    jest.spyOn(repository, 'list').mockResolvedValue([
      {
        id: 'audit-1',
        actor_id: 'user-1',
        actor_role: 'customer',
        action: 'wallet.topup',
        entity_type: 'wallet',
        entity_reference: 'wallet-1',
        amount: '100.00',
        reason: 'Top-up by card',
        metadata: { method: 'card' },
        created_at: new Date('2026-12-14T12:00:00.000Z'),
      },
    ]);
    const service = new AuditService(repository);
    const rows = await service.list({ limit: 50, offset: 0 });
    expect(rows[0]).toMatchObject({
      actorId: 'user-1',
      action: 'wallet.topup',
      amount: '100.00',
      entityReference: 'wallet-1',
    });
  });
});
