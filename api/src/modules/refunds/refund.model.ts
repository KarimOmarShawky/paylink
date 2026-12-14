export enum RefundRequestStatus {
  Pending = 'Pending',
  Approved = 'Approved',
  Rejected = 'Rejected',
}

export interface RefundRequest {
  id: string;
  payment_id: string;
  user_id: string;
  amount: string;
  status: RefundRequestStatus;
  rejection_reason: string | null;
  reviewed_by: string | null;
  created_at: Date;
  reviewed_at: Date | null;
}

export interface RefundPayment {
  id: string;
  user_id: string;
  wallet_id: string;
  total_amount: string;
  status: string;
}
