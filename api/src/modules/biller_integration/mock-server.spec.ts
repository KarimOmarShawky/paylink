import { afterEach, describe, expect, it } from '@jest/globals';
import { ChildProcess, spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { resolve } from 'node:path';

/**
 * Regression guard for PR #41: the mock biller program must actually
 * start, listen, and expose the handlers docker-compose and the
 * adapters rely on. A truncated mocks/server.js that exits silently
 * fails here instead of breaking the demo.
 */
const MOCK_SERVER = resolve(__dirname, '../../../../mocks/server.js');
const HMAC_SECRET = 'test-electroco-secret';

const children: ChildProcess[] = [];

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  return port;
}

async function startMock(biller: string): Promise<string> {
  const port = await freePort();
  const child = spawn(process.execPath, [MOCK_SERVER], {
    env: {
      ...process.env,
      BILLER: biller,
      PORT: String(port),
      ELECTROCO_HMAC_SECRET: HMAC_SECRET,
      MOCK_CALLBACK_DELAY_MS: '10',
      MOCK_SLOW_DELAY_MS: '10',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.push(child);
  let output = '';
  child.stdout?.on('data', (chunk) => { output += String(chunk); });
  child.stderr?.on('data', (chunk) => { output += String(chunk); });

  const baseUrl = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`mock ${biller} exited before listening: ${output}`);
    }
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) {
        await expect(response.json()).resolves.toMatchObject({ status: 'ok', biller });
        return baseUrl;
      }
    } catch {
      // Not listening yet.
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 25));
  }
  throw new Error(`mock ${biller} did not listen in time: ${output}`);
}

afterEach(async () => {
  await Promise.all(children.splice(0).map(async (child) => {
    if (child.exitCode !== null) return;
    child.kill('SIGTERM');
    await Promise.race([
      new Promise<void>((resolveExit) => child.once('exit', () => resolveExit())),
      new Promise<void>((resolveWait) => setTimeout(resolveWait, 1_000)),
    ]);
    if (child.exitCode === null) child.kill('SIGKILL');
  }));
});

function signedJson(body: unknown): { body: string; headers: Record<string, string> } {
  const serialized = JSON.stringify(body);
  return {
    body: serialized,
    headers: {
      'content-type': 'application/json',
      'x-signature': createHmac('sha256', HMAC_SECRET).update(serialized).digest('hex'),
    },
  };
}

describe('mock biller server startup and handlers', () => {
  it('ElectroCo v2 requires a valid HMAC signature and serves inquiry/payment/status', async () => {
    const baseUrl = await startMock('electroco');

    const unsigned = await fetch(`${baseUrl}/v2/inquiries`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ account_reference: '12345' }),
    });
    expect(unsigned.status).toBe(401);
    await expect(unsigned.json()).resolves.toMatchObject({ error_code: 'BAD_SIGNATURE' });

    const inquiry = signedJson({ account_reference: '12345', service_type: 'electricity' });
    const inquiryResponse = await fetch(`${baseUrl}/v2/inquiries`, { method: 'POST', ...inquiry });
    expect(inquiryResponse.status).toBe(200);
    await expect(inquiryResponse.json()).resolves.toMatchObject({
      status: 'open',
      amount_piastres: '35000',
    });

    const payment = signedJson({
      transaction_id: 'tx-electro-1',
      bill_reference: 'ELEC-BILL-12345',
      account_number: '12345',
      amount_piastres: '35000',
    });
    const paymentResponse = await fetch(`${baseUrl}/v2/payments`, { method: 'POST', ...payment });
    expect(paymentResponse.status).toBe(200);
    await expect(paymentResponse.json()).resolves.toMatchObject({ status: 'success' });

    const status = signedJson({ transaction_id: 'tx-electro-1' });
    const statusResponse = await fetch(`${baseUrl}/v2/status`, { method: 'POST', ...status });
    expect(statusResponse.status).toBe(200);
    await expect(statusResponse.json()).resolves.toMatchObject({ status: 'success' });
  }, 15_000);

  it('AquaCo serves SOAP inquiry/payment/status and rejects overpayment', async () => {
    const baseUrl = await startMock('aquaco');
    const postXml = (body: string) => fetch(`${baseUrl}/soap`, {
      method: 'POST',
      headers: { 'content-type': 'text/xml; charset=utf-8' },
      body,
    });

    const inquiry = await postXml('<Envelope><Body><Inquiry><AccountReference>999</AccountReference></Inquiry></Body></Envelope>');
    expect(inquiry.status).toBe(200);
    await expect(inquiry.text()).resolves.toContain('<AmountEgp>180.50</AmountEgp>');

    const overpayment = await postXml(
      '<Envelope><Body><Payment><TransactionId>tx-aqua-1</TransactionId>' +
      '<AccountNumber>999</AccountNumber><AmountEgp>999.00</AmountEgp></Payment></Body></Envelope>',
    );
    expect(overpayment.status).toBe(200);
    await expect(overpayment.text()).resolves.toContain('<ErrorCode>AQ-102</ErrorCode>');

    const status = await postXml(
      '<Envelope><Body><StatusQuery><TransactionId>tx-aqua-1</TransactionId></StatusQuery></Body></Envelope>',
    );
    expect(status.status).toBe(200);
    await expect(status.text()).resolves.toContain('<Status>failed</Status>');
  }, 15_000);

  it('TopUpNet serves inquiry/payment/status and sends the async callback', async () => {
    const baseUrl = await startMock('topupnet');
    const callbacks: unknown[] = [];
    const callbackServer = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk) => chunks.push(chunk as Buffer));
      req.on('end', () => {
        callbacks.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"status":"ok"}');
      });
    });
    await new Promise<void>((resolveListen) => callbackServer.listen(0, '127.0.0.1', resolveListen));
    const callbackAddress = callbackServer.address();
    const callbackPort = typeof callbackAddress === 'object' && callbackAddress ? callbackAddress.port : 0;

    try {
      const inquiry = await fetch(`${baseUrl}/inquiries`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ account_reference: '0100', amount_egp: '50.00' }),
      });
      expect(inquiry.status).toBe(200);
      await expect(inquiry.json()).resolves.toMatchObject({ status: 'open', amount_egp: '50.00' });

      const payment = await fetch(`${baseUrl}/payments`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          transaction_id: 'tx-topup-1',
          account_number: '0100',
          amount_egp: '50.00',
          callback_url: `http://127.0.0.1:${callbackPort}/callback`,
        }),
      });
      expect(payment.status).toBe(200);
      await expect(payment.json()).resolves.toMatchObject({ status: 'accepted' });

      const deadline = Date.now() + 2_000;
      while (callbacks.length === 0 && Date.now() < deadline) {
        await new Promise((resolveWait) => setTimeout(resolveWait, 25));
      }
      expect(callbacks).toEqual([
        expect.objectContaining({ transaction_id: 'tx-topup-1', status: 'success' }),
      ]);

      const status = await fetch(`${baseUrl}/status`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ transaction_id: 'tx-topup-1' }),
      });
      expect(status.status).toBe(200);
      await expect(status.json()).resolves.toMatchObject({ status: 'success' });
    } finally {
      await new Promise<void>((resolveClose) => callbackServer.close(() => resolveClose()));
    }
  }, 15_000);
});
