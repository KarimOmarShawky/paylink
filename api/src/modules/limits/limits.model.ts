export interface TransactionLimitsRow {
  id: string;
  min_amount: string;
  max_amount: string;
  basic_daily_limit: string;
  verified_daily_limit: string;
  updated_at: Date;
}

export interface TransactionLimitsSnapshot {
  minAmount: string;
  maxAmount: string;
  basicDailyLimit: string;
  verifiedDailyLimit: string;
}

export interface TransactionLimitsDTO extends TransactionLimitsSnapshot {
  updatedAt: Date;
}
