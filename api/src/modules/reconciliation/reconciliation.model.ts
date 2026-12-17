// FR-26: daily reconciliation against one biller's settlement file.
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
  | 'duplicate_in_settlement'
  | 'biller_mismatch';

export interface ReconciliationDifference {
  reference: string;
  differenceType: DifferenceType;
  settlementAmount: string | null;
  settlementStatus: string | null;
  paylinkAmount: string | null;
  paylinkStatus: string | null;
  detail: string;
}

// An Unknown payment the settlement evidence can settle under brief
// 2.5: paid -> Completed; failed, or absent from the complete daily
// file for its biller/date scope -> Failed (then Refunded by the
// payment lifecycle when the hold is released).
export interface ReconciliationResolutionCandidate {
  reference: string;
  outcome: 'completed' | 'failed';
  reason: 'settlement_paid' | 'settlement_failed' | 'missing_from_settlement';
  settlementAmount?: string;
}

export interface ReconciliationResult {
  settlementCount: number;
  matchedCount: number;
  differences: ReconciliationDifference[];
  resolutions: ReconciliationResolutionCandidate[];
}

export interface ReconciliationReportDTO {
  id: string;
  billerCode: string | null;
  settlementDate: string;
  createdBy: string | null;
  settlementCount: number;
  matchedCount: number;
  resolvedCount: number;
  differenceCount: number;
  differences: ReconciliationDifference[];
  createdAt: Date;
}
