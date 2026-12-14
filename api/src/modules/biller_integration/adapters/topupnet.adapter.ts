import {
  BillerAdapter, BillerInquiryRequest, BillerInquiryResult,
  BillerPaymentRequest, BillerPaymentResult, BillerStatusRequest,
} from '../integration.types';
import { BillerIntegrationError } from '../integration.errors';
import { DEFAULT_TIMEOUT_MS, postJson } from '../http';

interface TopUpResponse {
  status?: string;
  reference?: string;
  amount_egp?: string;
  due_date?: string;
  error_code?: string;
  message?: string;
}

export class TopUpNetAdapter implements BillerAdapter {
  readonly code = 'TOPUPNET' as const;
  constructor(
    private readonly baseUrl: string,
    private readonly callbackUrl?: string,
    private readonly timeoutMs = DEFAULT_TIMEOUT_MS,
  ) {}

  async inquire(request: BillerInquiryRequest): Promise<BillerInquiryResult> {
    const { data } = await postJson<TopUpResponse>(`${this.baseUrl}/inquiries`, {
      account_reference: request.accountReference,
      service_type: request.serviceType,
      client_reference: request.clientReference,
      // Mobile top-up has no fixed bill: the customer picks the amount.
      ...(request.amountEgp ? { amount_egp: request.amountEgp } : {}),
    }, {}, this.timeoutMs, false);
    if (!data.reference || !data.amount_egp) {
      throw new BillerIntegrationError('Malformed TopUpNet inquiry response', 'INVALID_RESPONSE', data);
    }
    return {
      billerCode: this.code,
      billReference: data.reference,
      amountEgp: data.amount_egp,
      currency: 'EGP',
      dueDate: data.due_date,
      rawStatus: data.status ?? 'unknown',
    };
  }

  async pay(request: BillerPaymentRequest): Promise<BillerPaymentResult> {
    const { data } = await postJson<TopUpResponse>(`${this.baseUrl}/payments`, {
      transaction_id: request.transactionId,
      bill_reference: request.billerReference,
      service_type: request.serviceType,
      account_number: request.accountNumber,
      amount_egp: request.billAmountEgp,
      callback_url: request.callbackUrl ?? this.callbackUrl,
    }, {}, this.timeoutMs);

    const status = this.mapStatus(data.status);

    return {
      billerCode: this.code,
      transactionId: request.transactionId,
      status,
      providerReference: data.reference,
      errorCode: data.error_code,
      message: data.message,
      rawResponse: data,
    };
  }
  async queryStatus(request: BillerStatusRequest): Promise<BillerPaymentResult> {
    const { data } = await postJson<TopUpResponse>(`${this.baseUrl}/status`, {
      transaction_id: request.transactionId,
      service_type: request.serviceType,
      account_number: request.accountNumber,
    }, {}, this.timeoutMs, false);
    return {
      billerCode: this.code,
      transactionId: request.transactionId,
      status: this.mapStatus(data.status),
      providerReference: data.reference,
      errorCode: data.error_code,
      message: data.message,
      rawResponse: data,
    };
  }

  private mapStatus(value?: string): BillerPaymentResult['status'] {
    const providerStatus = (value ?? '').toLowerCase();
    return ['success', 'completed'].includes(providerStatus) ? 'completed' :
      ['failed', 'rejected'].includes(providerStatus) ? 'failed' :
      ['accepted', 'pending', 'processing'].includes(providerStatus) ? 'pending' : 'unknown';
  }
}
