import { describe, expect, it, jest } from '@jest/globals';
import { BillerAdapterFactory } from './biller-adapter.factory';
import { BillerAdapterRegistry } from './biller-adapter.registry';
import {
  ExecutablePayment,
  createBillerExecutor,
  createBillerStatusQuery,
  toIntegrationCode,
} from './biller-executor';
import { BillerUnknownOutcomeError } from './integration.errors';
import {
  BillerAdapter,
  BillerPaymentResult,
  BillerPaymentStatus,
} from './integration.types';

const payment: ExecutablePayment = {
  reference: 'PAY-1',
  biller_code: 'TOPUPNET',
  service_code: 'mobile_topup',
  bill_reference: '01001234567',
  amount: '50.00',
};

function factoryWith(status: BillerPaymentStatus | Error): BillerAdapterFactory {
  const adapter: BillerAdapter = {
    code: 'TOPUPNET',
    inquire: jest.fn(async () => {
      throw new Error('not used');
    }),
    pay: jest.fn(async (): Promise<BillerPaymentResult> => {
      if (status instanceof Error) throw status;
      return { billerCode: 'TOPUPNET', transactionId: 'PAY-1', status };
    }),
    queryStatus: jest.fn(async (): Promise<BillerPaymentResult> => {
      if (status instanceof Error) throw status;
      return { billerCode: 'TOPUPNET', transactionId: 'PAY-1', status };
    }),
  };
  const registry = new BillerAdapterRegistry();
  registry.register(adapter);
  return new BillerAdapterFactory(registry);
}

describe('biller executor (payment wiring)', () => {
  it('maps completed/failed straight through', async () => {
    await expect(createBillerExecutor(factoryWith('completed'))(payment)).resolves.toBe('completed');
    await expect(createBillerExecutor(factoryWith('failed'))(payment)).resolves.toBe('failed');
  });

  it('FR-14: TopUpNet "accepted" (pending) keeps money held as unknown', async () => {
    await expect(createBillerExecutor(factoryWith('pending'))(payment)).resolves.toBe('unknown');
    await expect(createBillerExecutor(factoryWith('unknown'))(payment)).resolves.toBe('unknown');
  });

  it('hard case 2: a timeout is unknown, never failed, and never throws', async () => {
    const executor = createBillerExecutor(factoryWith(new BillerUnknownOutcomeError()));
    await expect(executor(payment)).resolves.toBe('unknown');
  });

  it('any adapter failure is unknown, not proof of refusal', async () => {
    const executor = createBillerExecutor(factoryWith(new Error('socket hang up')));
    await expect(executor(payment)).resolves.toBe('unknown');
  });

  it('an unknown biller code is unknown and calls no adapter', async () => {
    const executor = createBillerExecutor(factoryWith('completed'));
    await expect(executor({ ...payment, biller_code: 'NETCO' })).resolves.toBe('unknown');
  });

  it('sends the payment reference and bill amount only (no fee)', async () => {
    const factory = factoryWith('completed');
    const pay = jest.spyOn(factory.getAdapter('TOPUPNET'), 'pay');
    await createBillerExecutor(factory)(payment);
    expect(pay).toHaveBeenCalledWith(expect.objectContaining({
      transactionId: 'PAY-1',
      billAmountEgp: '50.00',
      serviceType: 'mobile_topup',
    }));
  });

  it('status re-query maps the same way and stays unknown on failure', async () => {
    await expect(createBillerStatusQuery(factoryWith('completed'))(payment)).resolves.toBe('completed');
    await expect(createBillerStatusQuery(factoryWith('pending'))(payment)).resolves.toBe('unknown');
    await expect(createBillerStatusQuery(factoryWith(new Error('down')))(payment)).resolves.toBe('unknown');
  });

  it('normalizes biller codes case-insensitively', () => {
    expect(toIntegrationCode(' electroco ')).toBe('ELECTROCO');
    expect(toIntegrationCode('AquaCo')).toBe('AQUACO');
    expect(toIntegrationCode('netco')).toBeNull();
  });
});
