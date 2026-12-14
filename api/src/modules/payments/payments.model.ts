export enum PaymentStatus {
  Initiated = 'initiated',
  FundsHeld = 'funds_held',
  SentToBiller = 'sent_to_biller',
  Completed = 'completed',
  Failed = 'failed',
  Unknown = 'unknown',
  Refunded = 'refunded',
  Rejected = 'rejected',
}

export interface Payment {
  id: string;
  reference: string;
  user_id: string;
  wallet_id: string;
  // Snapshot of the chosen biller/service. Amal's Biller Catalog is not
  // merged yet, so there is deliberately no foreign key to its tables.
  biller_code: string;
  service_code: string;
  bill_reference: string;
  // Money is always an exact decimal string, never a JS number.
  amount: string;
  fee_amount: string;
  // Agent who assisted the payment and the commission snapshot taken at
  // creation (40% of the fee per brief 2.6). Both are null/0.00 for a
  // plain customer payment; the commission is credited to the agent's
  // wallet only when the payment completes (FR-17).
  agent_id: string | null;
  commission_amount: string;
  total_amount: string;
  status: PaymentStatus;
  idempotency_key: string;
  failure_reason: string | null;
  // Unknown re-query bookkeeping: when the payment became Unknown,
  // how many re-queries already ran, and when the next one is due
  // (null once the 1/5/15 minute schedule is exhausted).
  unknown_since: Date | null;
  requery_attempts: number;
  next_requery_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface PaymentStateChange {
  id: string;
  sequence: string;
  payment_id: string;
  from_status: PaymentStatus | null;
  to_status: PaymentStatus;
  reason: string | null;
  created_at: Date;
}

// The payer fields the payment flow needs, read under a row lock.
export interface Payer {
  id: string;
  role: string;
  verification_level: string;
  status: string;
  blocked_until: Date | null;
}
