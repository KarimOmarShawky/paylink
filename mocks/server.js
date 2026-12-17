'use strict';
/**
 * Mock billers for PayLink (brief section 2.4): one small program, run
 * three times by docker-compose with BILLER=electroco|aquaco|topupnet.
 * No dependencies: plain node:http, so the image needs no npm install.
 *
 * Deterministic behaviour for demos and hard-case tests, driven by the
 * account / bill reference suffix:
 *   ...0000  payment refused by the biller        (hard case 3)
 *   ...9999  answer delayed past the 10s timeout  (hard case 2)
 *   ...7777  TopUpNet sends its callback twice    (hard case 6)
 * Anything else succeeds. ElectroCo speaks API v2 (amounts in
 * piastres, every request HMAC-SHA256 signed), AquaCo speaks SOAP-style
 * XML and rejects payments above the bill amount, TopUpNet answers
 * "accepted" first and calls the callback URL later (FR-14).
 */
const http = require('node:http');
const { createHmac, timingSafeEqual } = require('node:crypto');

const BILLER = (process.env.BILLER || 'electroco').toLowerCase();
const PORT = Number(process.env.PORT || 4001);
const HMAC_SECRET = process.env.ELECTROCO_HMAC_SECRET || 'dev-only-electroco-secret';
const CALLBACK_SECRET = process.env.TOPUPNET_CALLBACK_SECRET || '';
const CALLBACK_DELAY_MS = Number(process.env.MOCK_CALLBACK_DELAY_MS || 2000);
const SLOW_DELAY_MS = Number(process.env.MOCK_SLOW_DELAY_MS || 12000);

// The fixed bill each mock reports on inquiry.
const BILLS = {
  electroco: { amountEgp: '350.00', amountPiastres: '35000' },
  aquaco: { amountEgp: '180.50' },
  topupnet: { amountEgp: '50.00' },
};

// transaction_id -> { status: 'completed'|'failed'|'pending', reference }
const payments = new Map();

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(text);
}

function sendXml(res, status, body) {
  res.writeHead(status, { 'content-type': 'text/xml; charset=utf-8' });
  res.end(body);
}

function xmlEscape(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function tag(xml, name) {
  const match = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, 'i').exec(xml);
  return match ? match[1].trim() : undefined;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function outcomeFor(reference) {
  const value = String(reference || '');
  if (value.endsWith('0000')) return 'failed';
  return 'completed';
}

async function maybeSlow(reference) {
  if (String(reference || '').endsWith('9999')) await delay(SLOW_DELAY_MS);
}

function signatureOk(rawBody, provided) {
  if (!provided) return false;
  const expected = createHmac('sha256', HMAC_SECRET).update(rawBody).digest('hex');
  const a = Buffer.from(expected);
  const b = Buffer.from(String(provided));
  return a.length === b.length && timingSafeEqual(a, b);
}

// ---------------- ElectroCo: REST/JSON v2, piastres, signed ----------------
async function electroco(req, res, rawBody) {
  if (!signatureOk(rawBody, req.headers['x-signature'])) {
    return sendJson(res, 401, { status: 'failed', error_code: 'BAD_SIGNATURE', message: 'Invalid x-signature' });
  }
  let body;
  try { body = JSON.parse(rawBody || '{}'); } catch { return sendJson(res, 400, { status: 'failed', error_code: 'BAD_JSON' }); }

  if (req.url === '/v2/inquiries') {
    await maybeSlow(body.account_reference);
    return sendJson(res, 200, {
      status: 'open',
      reference: `ELEC-BILL-${body.account_reference || 'unknown'}`,
      amount_piastres: BILLS.electroco.amountPiastres,
      due_date: '2026-12-31',
    });
  }
  if (req.url === '/v2/payments') {
    await maybeSlow(body.account_number || body.bill_reference);
    const status = outcomeFor(body.account_number || body.bill_reference);
    payments.set(body.transaction_id, { status, reference: `ELEC-PAY-${body.transaction_id}` });
    return sendJson(res, 200, status === 'completed'
      ? { status: 'success', reference: `ELEC-PAY-${body.transaction_id}` }
      : { status: 'rejected', error_code: 'ELEC_REFUSED', message: 'ElectroCo refused the payment' });
  }
  if (req.url === '/v2/status') {
    const known = payments.get(body.transaction_id);
    if (!known) return sendJson(res, 200, { status: 'unknown', error_code: 'NOT_FOUND' });
    return sendJson(res, 200, {
      status: known.status === 'completed' ? 'success' : known.status,
      reference: known.reference,
    });
  }
  return sendJson(res, 404, { status: 'failed', error_code: 'NOT_FOUND' });
}

// ---------------- AquaCo: SOAP-style XML, slower, rejects overpayment ----------------
async function aquaco(req, res, rawBody) {
  const envelope = (inner) =>
    `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body>${inner}</soap:Body></soap:Envelope>`;

  if (rawBody.includes('<Inquiry>')) {
    const account = tag(rawBody, 'AccountReference') || 'unknown';
    await delay(300); // AquaCo is the slow biller (brief: 2-4s in production)
    await maybeSlow(account);
    return sendXml(res, 200, envelope(
      `<InquiryResponse><BillReference>AQUA-BILL-${xmlEscape(account)}</BillReference>` +
      `<AmountEgp>${BILLS.aquaco.amountEgp}</AmountEgp><Status>open</Status>` +
      `<DueDate>2026-12-31</DueDate></InquiryResponse>`,
    ));
  }
  if (rawBody.includes('<Payment>')) {
    const transactionId = tag(rawBody, 'TransactionId') || '';
    const account = tag(rawBody, 'AccountNumber') || '';
    const amount = Number(tag(rawBody, 'AmountEgp') || '0');
    await delay(300);
    await maybeSlow(account);
    if (amount > Number(BILLS.aquaco.amountEgp)) {
      payments.set(transactionId, { status: 'failed', reference: `AQUA-PAY-${transactionId}` });
      return sendXml(res, 200, envelope(
        '<PaymentResponse><Status>rejected</Status><ErrorCode>AQ-102</ErrorCode>' +
        '<Message>Amount exceeds bill</Message></PaymentResponse>',
      ));
    }
    const status = outcomeFor(account);
    payments.set(transactionId, { status, reference: `AQUA-PAY-${transactionId}` });
    return sendXml(res, 200, envelope(status === 'completed'
      ? `<PaymentResponse><Status>success</Status><ProviderReference>AQUA-PAY-${xmlEscape(transactionId)}</ProviderReference></PaymentResponse>`
      : '<PaymentResponse><Status>rejected</Status><ErrorCode>AQ-REFUSED</ErrorCode><Message>AquaCo refused the payment</Message></PaymentResponse>'));
  }
  if (rawBody.includes('<StatusQuery>')) {
    const transactionId = tag(rawBody, 'TransactionId') || '';
    const known = payments.get(transactionId);
    if (!known) return sendXml(res, 200, envelope('<StatusResponse><Status>unknown</Status><ErrorCode>NOT_FOUND</ErrorCode></StatusResponse>'));
    return sendXml(res, 200, envelope(
      `<StatusResponse><Status>${known.status === 'completed' ? 'success' : known.status}</Status>` +
      `<ProviderReference>${xmlEscape(known.reference)}</ProviderReference></StatusResponse>`,
    ));
  }
  return sendXml(res, 400, envelope('<Fault><ErrorCode>BAD_REQUEST</ErrorCode></Fault>'));
}

// ---------------- TopUpNet: async REST, accepted then callback ----------------
async function sendCallback(callbackUrl, payload) {
  try {
    await fetch(callbackUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(CALLBACK_SECRET ? { 'x-callback-secret': CALLBACK_SECRET } : {}),
      },
      body: JSON.stringify(payload),
    });
  } catch (error) {
    console.error('mock topupnet: callback failed', error.message);
  }
}

async function topupnet(req, res, rawBody) {
  let body;
  try { body = JSON.parse(rawBody || '{}'); } catch { return sendJson(res, 400, { status: 'failed', error_code: 'BAD_JSON' }); }

  if (req.url === '/inquiries') {
    await maybeSlow(body.account_reference);
    return sendJson(res, 200, {
      status: 'open',
      reference: `TOPUP-${body.account_reference || 'unknown'}`,
      // Top-up amount is chosen by the customer; default 50.00 EGP.
      amount_egp: body.amount_egp || BILLS.topupnet.amountEgp,
    });
  }
  if (req.url === '/payments') {
    await maybeSlow(body.account_number || body.bill_reference);
    const finalStatus = outcomeFor(body.account_number || body.bill_reference);
    payments.set(body.transaction_id, { status: 'pending', reference: `TOPUP-PAY-${body.transaction_id}` });
    const callbackUrl = body.callback_url || process.env.TOPUPNET_CALLBACK_URL;
    if (callbackUrl) {
      const payload = {
        callback_id: `cb-${body.transaction_id}`,
        transaction_id: body.transaction_id,
        provider_reference: `TOPUP-PAY-${body.transaction_id}`,
        status: finalStatus === 'completed' ? 'success' : 'failed',
        ...(finalStatus === 'failed'
          ? { error_code: 'TOPUP_REFUSED', message: 'TopUpNet refused the payment' }
          : {}),
      };
      const duplicate = String(body.account_number || body.bill_reference || '').endsWith('7777');
      setTimeout(async () => {
        payments.set(body.transaction_id, { status: finalStatus, reference: payload.provider_reference });
        await sendCallback(callbackUrl, payload);
        // Hard case 6 demo: the exact same callback a second time.
        if (duplicate) await sendCallback(callbackUrl, payload);
      }, CALLBACK_DELAY_MS);
    }
    return sendJson(res, 200, { status: 'accepted', reference: `TOPUP-PAY-${body.transaction_id}` });
  }
  if (req.url === '/status') {
    const known = payments.get(body.transaction_id);
    if (!known) return sendJson(res, 200, { status: 'unknown', error_code: 'NOT_FOUND' });
    return sendJson(res, 200, {
      status: known.status === 'completed' ? 'success' : known.status,
      reference: known.reference,
    });
  }
  return sendJson(res, 404, { status: 'failed', error_code: 'NOT_FOUND' });
}

const handlers = { electroco, aquaco, topupnet };

const server = http.createServer(async (req, res) => {
  try {
    if (req.method === 'GET' && req.url === '/health') {
      return sendJson(res, 200, { status: 'ok', biller: BILLER });
    }
    if (req.method !== 'POST') return sendJson(res, 405, { error: 'method not allowed' });
    const handler = handlers[BILLER];
    if (!handler) return sendJson(res, 500, { error: `unknown BILLER ${BILLER}` });
    const rawBody = await readBody(req);
    return await handler(req, res, rawBody);
  } catch (error) {
    console.error(`mock ${BILLER}:`, error);
    if (!res.headersSent) sendJson(res, 500, { error: 'mock internal error' });
  }
});

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`mock biller ${BILLER} listening on port ${PORT}`);
  });
}

module.exports = { server };
