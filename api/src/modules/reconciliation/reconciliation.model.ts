// FR-26: daily reconciliation against a biller settlement file.
export type SettlementStatus = 'paid' | 'failed';

export interface SettlementEntry {
  reference: string;
  // Bill amount as an exact decimal string (not amount + fee).
  amount: string;
  status: SettlementStatus;
}

// The PayLink side of the comparison.
export interface PayLinkPaymentSnapshot {
  reference: string;
  amount: string;
  status: string;
  biller_code: string;
}

export type DifferenceType =
  | 'unknown_reference'
  | 'missing_from_settlement'
  | 'amount_mismatch'
  | 'status_mismatch'
  | 'duplicate_in_settlement';

export interface ReconciliationDifference {
  reference: string;
  differenceType: DifferenceType;
  settlementAmount: string | null;
  settlementStatus: string | null;
  paylinkAmount: string | null;
  paylinkStatus: string | null;
  detail: string;
}

export interface ReconciliationResult {
  settlementCount: number;
  matchedCount: number;
  differences: ReconciliationDifference[];
}

export interface ReconciliationReportDTO {
  id: string;
  billerCode: string | null;
  settlementDate: string;
  createdBy: string | null;
  settlementCount: number;
  matchedCount: number;
  differenceCount: number;
  differences: ReconciliationDifference[];
  createdAt: Date;
}
