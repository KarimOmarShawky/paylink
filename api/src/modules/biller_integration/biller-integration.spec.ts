import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import { createHmac } from 'node:crypto';
import {
  BillerIntegrationError,
  BillerTimeoutError,
  BillerUnknownOutcomeError,
  createBillerAdapterFactory,
  egpToPiastres,
  loadBillerIntegrationConfig,
  piastresToEgp,
} from './index';
import { BillerAdapterRegistry } from './biller-adapter.registry';
import { ElectroCoAdapter } from './adapters/electroco.adapter';
import { AquaCoAdapter } from './adapters/aquaco.adapter';
import { TopUpNetAdapter } from './adapters/topupnet.adapter';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const xml = (body: string) => new Response(body, { status: 200 });

const payReq = {
  transactionId: 'tx-1',
  billerReference: 'BILL-1',
  serviceType: 'electricity',
  accountNumber: '12345',
  billAmountEgp: '350.00',
  currency: 'EGP' as const,
};

let fetchMock: ReturnType<typeof jest.spyOn>;
beforeEach(() => {
  fetchMock = jest.spyOn(globalThis, 'fetch');
});
afterEach(() => {
  jest.restoreAllMocks();
});
describe('money', () => {
  it('converts EGP to piastres exactly', () => {
    expect(egpToPiastres('350.00')).toBe('35000');
    expect(egpToPiastres('0.1')).toBe('10');
    expect(egpToPiastres('1.05')).toBe('105');
  });
  it('rejects malformed amounts', () => {
    expect(() => egpToPiastres('-1')).toThrow(BillerIntegrationError);
    expect(() => egpToPiastres('1.234')).toThrow(BillerIntegrationError);
    expect(() => egpToPiastres('abc')).toThrow(BillerIntegrationError);
  });
  it('converts piastres back to EGP', () => {
    expect(piastresToEgp('35000')).toBe('350.00');
    expect(piastresToEgp(5n)).toBe('0.05');
    expect(() => piastresToEgp('1.5')).toThrow(BillerIntegrationError);
  });
});

describe('registry + factory (hard case 8: new biller touches only this module)', () => {
  it('returns the registered adapter and rejects duplicates / unknown codes', () => {
    const registry = new BillerAdapterRegistry();
    const a = new TopUpNetAdapter('http://x');
    registry.register(a);
    expect(registry.has('TOPUPNET')).toBe(true);
    expect(registry.get('TOPUPNET')).toBe(a);
    expect(() => registry.register(a)).toThrow('already registered');
    expect(() => registry.get('AQUACO')).toThrow('No adapter registered');
  });
  it('factory wires the three billers from config', () => {
    const factory = createBillerAdapterFactory(loadBillerIntegrationConfig({}));
    expect(factory.getAdapter('ELECTROCO').code).toBe('ELECTROCO');
    expect(factory.getAdapter('AQUACO').code).toBe('AQUACO');
    expect(factory.getAdapter('TOPUPNET').code).toBe('TOPUPNET');
  });
});

describe('config (NFR-9)', () => {
  it('defaults to a 10s timeout and honours overrides', () => {
    expect(loadBillerIntegrationConfig({}).timeoutMs).toBe(10_000);
    expect(loadBillerIntegrationConfig({ BILLER_TIMEOUT_MS: '2500' }).timeoutMs).toBe(2500);
    expect(loadBillerIntegrationConfig({ BILLER_TIMEOUT_MS: 'nope' }).timeoutMs).toBe(10_000);
    expect(loadBillerIntegrationConfig({ ELECTROCO_BASE_URL: 'http://e' }).electroCoBaseUrl).toBe('http://e');
  });
});

describe('ElectroCo adapter (v2: piastres + HMAC)', () => {
  const adapter = new ElectroCoAdapter('http://electro', 'secret', 50);

  it('sends piastres, signs the exact body, maps success', async () => {
    fetchMock.mockResolvedValue(json({ status: 'success', reference: 'P-1' }));
    const res = await adapter.pay(payReq);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://electro/v2/payments');
    const body = JSON.parse(init.body);
    expect(body.amount_piastres).toBe('35000');
    expect(init.headers['x-signature']).toBe(createHmac('sha256', 'secret').update(init.body).digest('hex'));
    expect(res).toMatchObject({ status: 'completed', providerReference: 'P-1', billerCode: 'ELECTROCO' });
  });

  it('surfaces ElectroCo v2 invalid/missing signature rejection (401)', async () => {
    // Brief 2.4: signing is an ElectroCo v2 requirement. The mock
    // returns this shape when x-signature is absent or does not match
    // the exact request body; the adapter must not treat it as a
    // completed/failed payment result.
    fetchMock.mockResolvedValueOnce(
      json({ status: 'failed', error_code: 'BAD_SIGNATURE', message: 'Invalid x-signature' }, 401),
    );
    await expect(adapter.pay(payReq)).rejects.toMatchObject({
      providerCode: 'HTTP_401',
      cause: expect.objectContaining({ error_code: 'BAD_SIGNATURE' }),
    });
    fetchMock.mockResolvedValueOnce(
      json({ status: 'failed', error_code: 'BAD_SIGNATURE', message: 'Invalid x-signature' }, 401),
    );
    await expect(
      adapter.inquire({ accountReference: '1', serviceType: 'electricity', clientReference: 'c' }),
    ).rejects.toMatchObject({ providerCode: 'HTTP_401' });
  });

  it('maps failed / pending / unknown statuses', async () => {
    fetchMock.mockResolvedValueOnce(json({ status: 'rejected', error_code: 'E1' }));
    expect((await adapter.pay(payReq)).status).toBe('failed');
    fetchMock.mockResolvedValueOnce(json({ status: 'accepted' }));
    expect((await adapter.pay(payReq)).status).toBe('pending');
    fetchMock.mockResolvedValueOnce(json({ status: 'weird' }));
    expect((await adapter.pay(payReq)).status).toBe('unknown');
  });

  it('inquiry converts piastres back to EGP', async () => {
    fetchMock.mockResolvedValue(json({ reference: 'B-9', amount_piastres: 35000, status: 'open' }));
    const res = await adapter.inquire({ accountReference: '1', serviceType: 'electricity', clientReference: 'c' });
    expect(res).toMatchObject({ billReference: 'B-9', amountEgp: '350.00', currency: 'EGP' });
  });

  it('rejects malformed inquiry responses', async () => {
    fetchMock.mockResolvedValue(json({ status: 'open' }));
    await expect(
      adapter.inquire({ accountReference: '1', serviceType: 's', clientReference: 'c' }),
    ).rejects.toThrow('Malformed ElectroCo inquiry response');
    fetchMock.mockResolvedValue(json({ reference: 'x', amount_piastres: 'abc' }));
    await expect(
      adapter.inquire({ accountReference: '1', serviceType: 's', clientReference: 'c' }),
    ).rejects.toThrow('Invalid ElectroCo amount');
  });

  it('HARD CASE 2: a silent biller on payment => BillerUnknownOutcomeError (never Failed)', async () => {
    fetchMock.mockImplementation((_u: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      }));
    await expect(adapter.pay(payReq)).rejects.toBeInstanceOf(BillerUnknownOutcomeError);
  });

  it('a silent biller on inquiry => plain timeout (safe to retry)', async () => {
    fetchMock.mockImplementation((_u: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      }));
    await expect(
      adapter.inquire({ accountReference: '1', serviceType: 's', clientReference: 'c' }),
    ).rejects.toBeInstanceOf(BillerTimeoutError);
  });

  it('normalises HTTP errors and network errors', async () => {
    fetchMock.mockResolvedValueOnce(json({ message: 'boom' }, 500));
    await expect(adapter.pay(payReq)).rejects.toMatchObject({ providerCode: 'HTTP_500' });
    fetchMock.mockRejectedValueOnce(new TypeError('socket hang up'));
    await expect(adapter.pay(payReq)).rejects.toMatchObject({ providerCode: 'NETWORK_ERROR' });
  });
});

describe('AquaCo adapter (SOAP/XML)', () => {
  const adapter = new AquaCoAdapter('http://aqua/soap', 'AquaCo', 50);

  it('parses an inquiry response (multi-line XML)', async () => {
    fetchMock.mockResolvedValue(xml('<Envelope><Body>\n<BillReference>A-1</BillReference>\n<AmountEgp>120.50</AmountEgp><Status>open</Status></Body></Envelope>'));
    const res = await adapter.inquire({ accountReference: '9', serviceType: 'water', clientReference: 'c' });
    expect(res).toMatchObject({ billReference: 'A-1', amountEgp: '120.50', rawStatus: 'open' });
  });

  it('HARD CASE 3: rejection (amount > bill) maps to failed with the provider error code', async () => {
    fetchMock.mockResolvedValue(xml('<R><Status>rejected</Status><ErrorCode>AQ-102</ErrorCode><Message>Amount exceeds bill</Message></R>'));
    const res = await adapter.pay({ ...payReq, billAmountEgp: '999.00' });
    expect(res).toMatchObject({ status: 'failed', errorCode: 'AQ-102', message: 'Amount exceeds bill' });
  });

  it('maps success/pending/unknown and escapes XML in requests', async () => {
    fetchMock.mockResolvedValueOnce(xml('<R><Status>success</Status><ProviderReference>PR</ProviderReference></R>'));
    expect((await adapter.pay({ ...payReq, accountNumber: 'A&B<1>' })).status).toBe('completed');
    expect(String(fetchMock.mock.calls[0][1].body)).toContain('A&amp;B&lt;1&gt;');
    expect(fetchMock.mock.calls[0][1].headers.SOAPAction).toBe('AquaCo');
    fetchMock.mockResolvedValueOnce(xml('<R><Status>pending</Status></R>'));
    expect((await adapter.pay(payReq)).status).toBe('pending');
    fetchMock.mockResolvedValueOnce(xml('<R/>'));
    expect((await adapter.pay(payReq)).status).toBe('unknown');
  });

  it('rejects an inquiry without the expected tags', async () => {
    fetchMock.mockResolvedValue(xml('<R><Status>open</Status></R>'));
    await expect(
      adapter.inquire({ accountReference: '1', serviceType: 's', clientReference: 'c' }),
    ).rejects.toThrow('Malformed AquaCo inquiry XML');
  });
});

describe('TopUpNet adapter (async REST)', () => {
  const adapter = new TopUpNetAdapter('http://topup', 'http://cb', 50);

  it('"accepted" is pending, NOT completed, and sends the callback url', async () => {
    fetchMock.mockResolvedValue(json({ status: 'accepted', reference: 'T-1' }));
    const res = await adapter.pay(payReq);
    expect(res.status).toBe('pending');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).callback_url).toBe('http://cb');
  });

  it('maps completed/failed/unknown and per-request callback override', async () => {
    fetchMock.mockResolvedValueOnce(json({ status: 'success' }));
    expect((await adapter.pay(payReq)).status).toBe('completed');
    fetchMock.mockResolvedValueOnce(json({ status: 'failed' }));
    expect((await adapter.pay({ ...payReq, callbackUrl: 'http://other' })).status).toBe('failed');
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).callback_url).toBe('http://other');
    fetchMock.mockResolvedValueOnce(json({}));
    expect((await adapter.pay(payReq)).status).toBe('unknown');
  });

  it('inquiry returns the bill and rejects malformed responses', async () => {
    fetchMock.mockResolvedValueOnce(json({ reference: 'T-2', amount_egp: '50.00', status: 'open' }));
    expect((await adapter.inquire({ accountReference: '0100', serviceType: 'topup', clientReference: 'c' })).amountEgp).toBe('50.00');
    fetchMock.mockResolvedValueOnce(json({}));
    await expect(
      adapter.inquire({ accountReference: '0100', serviceType: 'topup', clientReference: 'c' }),
    ).rejects.toThrow('Malformed TopUpNet inquiry response');
  });
});
