export type BillerIntegrationCode = 'ELECTROCO' | 'AQUACO' | 'TOPUPNET';

export interface BillerInquiryRequest {
  accountReference: string;
  serviceType: string;
  clientReference: string;
  /** Top-up only: the amount the customer chose. Billers with a fixed
   *  bill amount (ElectroCo/AquaCo) ignore it. */
  amountEgp?: string;
}

/** Re-query an earlier payment without paying again (FR-13 retries). */
export interface BillerStatusRequest {
  transactionId: string;
  serviceType: string;
  accountNumber: string;
}

export interface BillerInquiryResult {
  billerCode: BillerIntegrationCode;
  billReference: string;
  amountEgp: string;
  currency: 'EGP';
  dueDate?: string;
  rawStatus: string;
}

export interface BillerPaymentRequest {
  transactionId: string;
  billerReference: string;
  serviceType: string;
  accountNumber: string;
  /** Actual bill amount only. Excludes PayLink fees. */
  billAmountEgp: string;
  currency: 'EGP';
  callbackUrl?: string;
  metadata?: Record<string, string>;
}

export type BillerPaymentStatus = 'completed' | 'failed' | 'pending' | 'unknown';

export interface BillerPaymentResult {
  billerCode: BillerIntegrationCode;
  transactionId: string;
  status: BillerPaymentStatus;
  providerReference?: string;
  errorCode?: string;
  message?: string;
  rawResponse?: unknown;
}

export interface TopUpNetCallback {
  callbackId: string;
  transactionId: string;
  providerReference?: string;
  status: 'success' | 'failed';
  errorCode?: string;
  message?: string;
}

export interface BillerAdapter {
  readonly code: BillerIntegrationCode;
  inquire(request: BillerInquiryRequest): Promise<BillerInquiryResult>;
  pay(request: BillerPaymentRequest): Promise<BillerPaymentResult>;
  /** Ask for the final outcome of a payment already sent. Must never
   *  create a new payment at the biller. */
  queryStatus(request: BillerStatusRequest): Promise<BillerPaymentResult>;
}
