import { PoolClient } from 'pg';
import {
  VelocityRepository,
  VelocityService,
} from './velocity.service';

// FR-19 with the brief's numbers: more than 5 payments in 60
// seconds blocks the account for 10 minutes.
const config = { maxPayments: 5, windowSeconds: 60, blockMinutes: 10 };
const now = new Date('2026-12-14T12:00:00.000Z');
const fakeClient = {} as PoolClient;

function makeService(recentCount: number) {
  const repository: jest.Mocked<VelocityRepository> = {
    countRecentPayments: jest.fn().mockResolvedValue(recentCount),
    blockUserForVelocity: jest.fn().mockResolvedValue(undefined),
  };
  return { repository, service: new VelocityService(repository, config) };
}

describe('VelocityService (FR-19)', () => {
  it('allows the 5th payment inside the window', () => {
    const { service } = makeService(4);
    expect(service.evaluate(4, now).blocked).toBe(false);
  });

  it('blocks on the 6th payment inside 60 seconds, for 10 minutes', () => {
    const { service } = makeService(5);
    const decision = service.evaluate(5, now);
    expect(decision.blocked).toBe(true);
    expect(decision.blockedUntil?.toISOString()).toBe(
      '2026-12-14T12:10:00.000Z',
    );
    expect(decision.reason).toContain('Velocity limit');
  });

  it('counts only the configured window and writes the block', async () => {
    const { repository, service } = makeService(5);
    const decision = await service.checkAndBlock(
      fakeClient,
      'user-1',
      'payment-6',
      now,
    );
    expect(decision.blocked).toBe(true);
    expect(repository.countRecentPayments).toHaveBeenCalledWith(
      fakeClient,
      'user-1',
      'payment-6',
      new Date('2026-12-14T11:59:00.000Z'),
    );
    expect(repository.blockUserForVelocity).toHaveBeenCalledWith(
      fakeClient,
      'user-1',
      new Date('2026-12-14T12:10:00.000Z'),
      expect.stringContaining('Velocity limit'),
    );
  });

  it('does not block below the limit', async () => {
    const { repository, service } = makeService(2);
    const decision = await service.checkAndBlock(
      fakeClient,
      'user-1',
      'payment-3',
      now,
    );
    expect(decision.blocked).toBe(false);
    expect(repository.blockUserForVelocity).not.toHaveBeenCalled();
  });
});
