import {
  BillerAdapter, BillerInquiryRequest, BillerInquiryResult,
  BillerPaymentRequest, BillerPaymentResult, BillerStatusRequest,
} from '../integration.types';
import { BillerIntegrationError } from '../integration.errors';
import { DEFAULT_TIMEOUT_MS, postXml } from '../http';

function xmlEscape(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

// Minimal tag reader for the agreed mock response shape. Replace with a proper
// XML parser if the provider returns namespaces/attributes/nested mixed content.
function tag(xml: string, name: string): string | undefined {
  const match = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, 'i').exec(xml);
  return match?.[1]?.replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

export class AquaCoAdapter implements BillerAdapter {
  readonly code = 'AQUACO' as const;
  constructor(
    private readonly endpoint: string,
    private readonly soapAction = 'AquaCo',
    private readonly timeoutMs = DEFAULT_TIMEOUT_MS,
  ) {}

  async inquire(request: BillerInquiryRequest): Promise<BillerInquiryResult> {
    const xml = `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><Inquiry><AccountReference>${xmlEscape(request.accountReference)}</AccountReference><ServiceType>${xmlEscape(request.serviceType)}</ServiceType><ClientReference>${xmlEscape(request.clientReference)}</ClientReference></Inquiry></soap:Body></soap:Envelope>`;
    const { data } = await postXml<string>(this.endpoint, xml, { SOAPAction: this.soapAction }, this.timeoutMs, false);
    const reference = tag(data, 'BillReference');
    const amount = tag(data, 'AmountEgp');
    if (!reference || !amount) throw new BillerIntegrationError('Malformed AquaCo inquiry XML', 'INVALID_RESPONSE', data);
    return {
      billerCode: this.code,
      billReference: reference,
      amountEgp: amount,
      currency: 'EGP',
      dueDate: tag(data, 'DueDate'),
      rawStatus: tag(data, 'Status') ?? 'unknown',
    };
  }

  async pay(request: BillerPaymentRequest): Promise<BillerPaymentResult> {
    const xml = `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><Payment><TransactionId>${xmlEscape(request.transactionId)}</TransactionId><BillReference>${xmlEscape(request.billerReference)}</BillReference><ServiceType>${xmlEscape(request.serviceType)}</ServiceType><AccountNumber>${xmlEscape(request.accountNumber)}</AccountNumber><AmountEgp>${xmlEscape(request.billAmountEgp)}</AmountEgp></Payment></soap:Body></soap:Envelope>`;
    const { data } = await postXml<string>(this.endpoint, xml, { SOAPAction: this.soapAction }, this.timeoutMs);
    const status = (tag(data, 'Status') ?? '').toLowerCase();
    const mapped: BillerPaymentResult['status'] =
      ['success', 'completed'].includes(status) ? 'completed' :
      ['failed', 'rejected'].includes(status) ? 'failed' :
      ['pending', 'accepted'].includes(status) ? 'pending' : 'unknown';
    return {
      billerCode: this.code,
      transactionId: request.transactionId,
      status: mapped,
      providerReference: tag(data, 'ProviderReference'),
      errorCode: tag(data, 'ErrorCode'),
      message: tag(data, 'Message'),
      rawResponse: data,
    };
  }
  async queryStatus(request: BillerStatusRequest): Promise<BillerPaymentResult> {
    const xml = `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><StatusQuery><TransactionId>${xmlEscape(request.transactionId)}</TransactionId><ServiceType>${xmlEscape(request.serviceType)}</ServiceType><AccountNumber>${xmlEscape(request.accountNumber)}</AccountNumber></StatusQuery></soap:Body></soap:Envelope>`;
    const { data } = await postXml<string>(this.endpoint, xml, { SOAPAction: this.soapAction }, this.timeoutMs, false);
    const status = (tag(data, 'Status') ?? '').toLowerCase();
    const mapped: BillerPaymentResult['status'] =
      ['success', 'completed'].includes(status) ? 'completed' :
      ['failed', 'rejected'].includes(status) ? 'failed' :
      ['pending', 'accepted'].includes(status) ? 'pending' : 'unknown';
    return {
      billerCode: this.code,
      transactionId: request.transactionId,
      status: mapped,
      providerReference: tag(data, 'ProviderReference'),
      errorCode: tag(data, 'ErrorCode'),
      message: tag(data, 'Message'),
      rawResponse: data,
    };
  }
}
