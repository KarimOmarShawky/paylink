import { createHmac } from 'node:crypto';
import {
  BillerAdapter, BillerInquiryRequest, BillerInquiryResult,
  BillerPaymentRequest, BillerPaymentResult, BillerStatusRequest,
} from '../integration.types';
import { BillerIntegrationError } from '../integration.errors';
import { egpToPiastres, piastresToEgp } from '../money';
import { DEFAULT_TIMEOUT_MS, postJson } from '../http';

interface ElectroResponse {
  status?: string;
  reference?: string;
  amount_piastres?: string | number;
  due_date?: string;
  error_code?: string;
  message?: string;
}

export class ElectroCoAdapter implements BillerAdapter {
  readonly code = 'ELECTROCO' as const;
  constructor(
    private readonly baseUrl: string,
    private readonly hmacSecret: string,
    private readonly timeoutMs = DEFAULT_TIMEOUT_MS,
  ) {}

  private signature(body: string): string {
    return createHmac('sha256', this.hmacSecret).update(body).digest('hex');
  }

  async inquire(request: BillerInquiryRequest): Promise<BillerInquiryResult> {
    const body = {
      account_reference: request.accountReference,
      service_type: request.serviceType,
      client_reference: request.clientReference,
    };
    const serialized = JSON.stringify(body);
    const response = await postJson<ElectroResponse>(
      `${this.baseUrl}/v2/inquiries`,
      serialized,
      { 'x-signature': this.signature(serialized) },
      this.timeoutMs,
      false,
    );
    if (!response.data.reference || response.data.amount_piastres == null) {
      throw new BillerIntegrationError('Malformed ElectroCo inquiry response', 'INVALID_RESPONSE', response.data);
    }
    return {
      billerCode: this.code,
      billReference: response.data.reference,
      amountEgp: this.toEgp(response.data.amount_piastres),
      currency: 'EGP',
      dueDate: response.data.due_date,
      rawStatus: response.data.status ?? 'unknown',
    };
  }

  async pay(request: BillerPaymentRequest): Promise<BillerPaymentResult> {
    const body = {
      transaction_id: request.transactionId,
      bill_reference: request.billerReference,
      service_type: request.serviceType,
      account_number: request.accountNumber,
      amount_piastres: egpToPiastres(request.billAmountEgp),
    };
    const serialized = JSON.stringify(body);
    const response = await postJson<ElectroResponse>(
      `${this.baseUrl}/v2/payments`,
      serialized,
      { 'x-signature': this.signature(serialized) },
      this.timeoutMs,
    );
    const status = this.mapStatus(response.data.status);
    return {
      billerCode: this.code,
      transactionId: request.transactionId,
      status,
      providerReference: response.data.reference,
      errorCode: response.data.error_code,
      message: response.data.message,
      rawResponse: response.data,
    };
  }

  async queryStatus(request: BillerStatusRequest): Promise<BillerPaymentResult> {
    const serialized = JSON.stringify({
      transaction_id: request.transactionId,
      service_type: request.serviceType,
      account_number: request.accountNumber,
    });
    // Read-only re-query: a timeout here is safe to retry (sideEffect=false).
    const response = await postJson<ElectroResponse>(
      `${this.baseUrl}/v2/status`,
      serialized,
      { 'x-signature': this.signature(serialized) },
      this.timeoutMs,
      false,
    );
    return {
      billerCode: this.code,
      transactionId: request.transactionId,
      status: this.mapStatus(response.data.status),
      providerReference: response.data.reference,
      errorCode: response.data.error_code,
      message: response.data.message,
      rawResponse: response.data,
    };
  }

  private mapStatus(value?: string): BillerPaymentResult['status'] {
    switch ((value ?? '').toLowerCase()) {
      case 'success': case 'completed': return 'completed';
      case 'failed': case 'rejected': return 'failed';
      case 'accepted': case 'pending': return 'pending';
      default: return 'unknown';
    }
  }

  private toEgp(value: string | number): string {
    try {
      return piastresToEgp(String(value));
    } catch {
      throw new BillerIntegrationError('Invalid ElectroCo amount', 'INVALID_RESPONSE', value);
    }
  }
}
