// FR-25: every money movement and admin action is written to an
// audit log with who (actor), when (created_at) and why (reason).
export const AuditAction = {
  PaymentHeld: 'payment.held',
  PaymentCharged: 'payment.charged',
  PaymentReleasedRefunded: 'payment.released_refunded',
  PaymentUnknown: 'payment.unknown',
  PaymentRejected: 'payment.rejected',
  PaymentResolved: 'payment.resolved',
  WalletTopUp: 'wallet.topup',
  AccountVelocityBlocked: 'account.velocity_blocked',
  ReconciliationReportCreated: 'reconciliation.report_created',
  SettlementFileReceived: 'reconciliation.settlement_file_received',
  RefundRequested: 'refund.requested',
  RefundApproved: 'refund.approved',
  RefundRejected: 'refund.rejected',
  UserVerificationUpgraded: 'user.verification_upgraded',
  UserBlocked: 'user.blocked',
  UserUnblocked: 'user.unblocked',
  FeeRuleUpdated: 'fee_rule.updated',
  FeePromotionCreated: 'fee_promotion.created',
  LimitsUpdated: 'limits.updated',
  BillerCreated: 'biller.created',
  BillerUpdated: 'biller.updated',
  BillerServiceCreated: 'biller_service.created',
  BillerServiceUpdated: 'biller_service.updated',
  BillerInputFieldCreated: 'biller_input_field.created',
  BillerInputFieldUpdated: 'biller_input_field.updated',
} as const;

export type AuditActionType =
  (typeof AuditAction)[keyof typeof AuditAction];

export interface AuditEntryInput {
  // Null actor means the system itself (scheduler, biller outcome).
  actorId: string | null;
  actorRole: string;
  action: AuditActionType;
  entityType:
    | 'payment'
    | 'wallet'
    | 'user'
    | 'reconciliation_report'
    | 'reconciliation_settlement_file'
    | 'refund_request'
    | 'fee_rule'
    | 'fee_promotion'
    | 'transaction_limits'
    | 'biller'
    | 'biller_service'
    | 'biller_input_field';
  entityReference: string;
  // Exact decimal string, never a JS number. Null when no money moved.
  amount: string | null;
  reason: string | null;
  metadata?: Record<string, unknown>;
}

export interface AuditLogRow {
  id: string;
  actor_id: string | null;
  actor_role: string;
  action: string;
  entity_type: string;
  entity_reference: string;
  amount: string | null;
  reason: string | null;
  metadata: Record<string, unknown>;
  created_at: Date;
}

export interface AuditLogDTO {
  id: string;
  actorId: string | null;
  actorRole: string;
  action: string;
  entityType: string;
  entityReference: string;
  amount: string | null;
  reason: string | null;
  metadata: Record<string, unknown>;
  createdAt: Date;
}
