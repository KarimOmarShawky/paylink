import { describe, expect, it, jest } from '@jest/globals';
import { AppError } from '../../lib/error/error';
import { TopUpNetCallback } from './integration.types';
import {
  BillerCallbackRepository,
  CallbackClaim,
} from './topupnet-callback.repository';
import { TopUpNetCallbackService } from './topupnet-callback.service';

const callback: TopUpNetCallback = {
  callbackId: 'cb-1',
  transactionId: 'PAY-1',
  status: 'success',
};

/** In-memory stand-in for the UNIQUE(provider, callback_id) claim. */
class FakeCallbackRepository {
  rows = new Map<string, { status: string; outcome: string; transactionId: string }>();

  async claim(
    _provider: string,
    callbackId: string,
    transactionId: string,
    outcome: 'success' | 'failed',
  ): Promise<CallbackClaim> {
    const row = this.rows.get(callbackId);
    if (!row || row.status === 'failed') {
      this.rows.set(callbackId, { status: 'processing', outcome, transactionId });
      return { kind: 'claimed' };
    }
    return row.status === 'processed'
      ? { kind: 'duplicate-processed', outcome: row.outcome, transactionId: row.transactionId }
      : { kind: 'duplicate-processing', outcome: row.outcome, transactionId: row.transactionId };
  }

  async markProcessed(_provider: string, callbackId: string): Promise<void> {
    const row = this.rows.get(callbackId);
    if (row) row.status = 'processed';
  }

  async markFailed(_provider: string, callbackId: string): Promise<void> {
    const row = this.rows.get(callbackId);
    if (row) row.status = 'failed';
  }
}

function build(settleStatus = 'completed', secret?: string) {
  const repo = new FakeCallbackRepository();
  const settle = jest.fn(async (_ref: string, _outcome: 'completed' | 'failed') => ({
    status: settleStatus,
  }));
  const service = new TopUpNetCallbackService(
    repo as unknown as BillerCallbackRepository,
    settle,
    secret,
  );
  return { repo, settle, service };
}

describe('TopUpNet callback (FR-14)', () => {
  it('settles the payment once on success', async () => {
    const { service, settle } = build();
    const result = await service.handle(callback, undefined, {});
    expect(settle).toHaveBeenCalledTimes(1);
    expect(settle).toHaveBeenCalledWith('PAY-1', 'completed');
    expect(result).toMatchObject({ received: true, ignored: false, paymentStatus: 'completed' });
  });

  it('settles as failed (hold released / refunded) on failure', async () => {
    const { service, settle } = build('refunded');
    const result = await service.handle({ ...callback, status: 'failed' }, undefined, {});
    expect(settle).toHaveBeenCalledWith('PAY-1', 'failed');
    expect(result).toMatchObject({ ignored: false, paymentStatus: 'refunded' });
  });

  it('HARD CASE 6: the same success callback twice completes once', async () => {
    const { service, settle } = build();
    await service.handle(callback, undefined, {});
    const second = await service.handle(callback, undefined, {});
    expect(settle).toHaveBeenCalledTimes(1);
    expect(second).toMatchObject({ received: true, ignored: true, duplicate: true });
  });

  it('a duplicate with the opposite outcome is still ignored (first wins)', async () => {
    const { service, settle } = build();
    await service.handle(callback, undefined, {});
    const second = await service.handle({ ...callback, status: 'failed' }, undefined, {});
    expect(settle).toHaveBeenCalledTimes(1);
    expect(second.ignored).toBe(true);
  });

  it('a fresh callback_id after a final state moves no money', async () => {
    // Payment already refunded; settler (resolveUnknown) returns it as-is.
    const { service } = build('refunded');
    const result = await service.handle({ ...callback, callbackId: 'cb-2' }, undefined, {});
    expect(result).toMatchObject({ ignored: true, paymentStatus: 'refunded' });
  });

  it('rejects a wrong or missing secret when one is configured', async () => {
    const { service, settle } = build('completed', 's3cret');
    await expect(service.handle(callback, 'wrong', {})).rejects.toMatchObject({ statusCode: 401 });
    await expect(service.handle(callback, undefined, {})).rejects.toBeInstanceOf(AppError);
    expect(settle).not.toHaveBeenCalled();
    await expect(service.handle(callback, 's3cret', {})).resolves.toMatchObject({ ignored: false });
  });

  it('a settle failure releases the claim so the provider retry can settle', async () => {
    const repo = new FakeCallbackRepository();
    let attempts = 0;
    const settle = jest.fn(async (_ref: string, _outcome: 'completed' | 'failed') => {
      attempts += 1;
      if (attempts === 1) throw new AppError('Payment not found', 404);
      return { status: 'completed' };
    });
    const service = new TopUpNetCallbackService(
      repo as unknown as BillerCallbackRepository,
      settle,
    );
    await expect(service.handle(callback, undefined, {})).rejects.toMatchObject({ statusCode: 404 });
    const retry = await service.handle(callback, undefined, {});
    expect(retry).toMatchObject({ ignored: false, paymentStatus: 'completed' });
    expect(settle).toHaveBeenCalledTimes(2);
  });

  it('a duplicate arriving while the first is processing gets 409 to retry', async () => {
    const { service, repo } = build();
    repo.rows.set('cb-1', { status: 'processing', outcome: 'success', transactionId: 'PAY-1' });
    await expect(service.handle(callback, undefined, {})).rejects.toMatchObject({ statusCode: 409 });
  });
});
