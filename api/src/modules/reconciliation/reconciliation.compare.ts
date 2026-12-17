import { toPiasters } from '../../lib/money';
import {
  PayLinkPaymentSnapshot,
  ReconciliationDifference,
  ReconciliationResolutionCandidate,
  ReconciliationResult,
  SettlementEntry,
} from './reconciliation.model';

// Pure comparison (FR-26, hard case 7, brief 2.5). It flags true
// differences and identifies Unknown payments the settlement evidence
// can settle. It moves no money itself: ReconciliationService asks
// Payment Processing to settle candidates inside the report
// transaction, rechecking biller/amount/status under locks.
//
// Rules:
// - Unknown + settlement paid (same biller/amount) -> Completed.
// - Unknown + settlement failed (same biller/amount) -> Failed.
// - Unknown absent from its biller's complete file for a settlement
//   date on/after its creation date -> Failed. The repository only
//   supplies Unknown payments in that biller/date scope, plus every
//   payment named by the file so biller mismatches can be flagged.
// - Completed missing from the file, refunded/failed listed paid,
//   amount/biller mismatches and duplicates stay differences. In
//   particular Hard Case 7 (failed listed paid) is never auto-fixed.
export function compareSettlement(
  billerCode: string,
  settlement: SettlementEntry[],
  paylinkPayments: PayLinkPaymentSnapshot[],
): ReconciliationResult {
  const differences: ReconciliationDifference[] = [];
  const resolutions: ReconciliationResolutionCandidate[] = [];
  const byReference = new Map(
    paylinkPayments.map((payment) => [payment.reference, payment]),
  );
  const seenInSettlement = new Set<string>();
  let matchedCount = 0;
  const sameBiller = (payment: PayLinkPaymentSnapshot): boolean =>
    payment.biller_code.toLowerCase() === billerCode.trim().toLowerCase();

  for (const entry of settlement) {
    if (seenInSettlement.has(entry.reference)) {
      differences.push({
        reference: entry.reference,
        differenceType: 'duplicate_in_settlement',
        settlementAmount: entry.amount,
        settlementStatus: entry.status,
        paylinkAmount: byReference.get(entry.reference)?.amount ?? null,
        paylinkStatus: byReference.get(entry.reference)?.status ?? null,
        detail: 'Reference appears more than once in the settlement file',
      });
      continue;
    }
    seenInSettlement.add(entry.reference);

    const payment = byReference.get(entry.reference);
    if (!payment) {
      differences.push({
        reference: entry.reference,
        differenceType: 'unknown_reference',
        settlementAmount: entry.amount,
        settlementStatus: entry.status,
        paylinkAmount: null,
        paylinkStatus: null,
        detail: 'Settlement lists a payment PayLink has no record of',
      });
      continue;
    }

    let matched = true;
    if (!sameBiller(payment)) {
      matched = false;
      differences.push({
        reference: entry.reference,
        differenceType: 'biller_mismatch',
        settlementAmount: entry.amount,
        settlementStatus: entry.status,
        paylinkAmount: payment.amount,
        paylinkStatus: payment.status,
        detail:
          `Settlement file is for biller ${billerCode} but PayLink ` +
          `payment belongs to ${payment.biller_code}; no money was moved`,
      });
    }
    const amountMatches =
      toPiasters(entry.amount) === toPiasters(payment.amount);
    if (!amountMatches) {
      matched = false;
      differences.push({
        reference: entry.reference,
        differenceType: 'amount_mismatch',
        settlementAmount: entry.amount,
        settlementStatus: entry.status,
        paylinkAmount: payment.amount,
        paylinkStatus: payment.status,
        detail: `Settlement amount ${entry.amount} EGP differs from PayLink amount ${payment.amount} EGP`,
      });
    }

    if (
      payment.status === 'unknown' &&
      sameBiller(payment) &&
      amountMatches
    ) {
      matched = false;
      resolutions.push({
        reference: entry.reference,
        outcome: entry.status === 'paid' ? 'completed' : 'failed',
        reason:
          entry.status === 'paid' ? 'settlement_paid' : 'settlement_failed',
        settlementAmount: entry.amount,
      });
      continue;
    }

    const settlementPaid = entry.status === 'paid';
    const paylinkPaid = payment.status === 'completed';
    const paylinkFailed =
      payment.status === 'failed' || payment.status === 'refunded';
    const statusMatches =
      (settlementPaid && paylinkPaid) || (!settlementPaid && paylinkFailed);
    if (!statusMatches) {
      matched = false;
      differences.push({
        reference: entry.reference,
        differenceType: 'status_mismatch',
        settlementAmount: entry.amount,
        settlementStatus: entry.status,
        paylinkAmount: payment.amount,
        paylinkStatus: payment.status,
        detail:
          `Settlement says ${entry.status} but PayLink has ` +
          `${payment.status}; support must review before any money moves`,
      });
    }

    if (matched) matchedCount += 1;
  }

  for (const payment of paylinkPayments) {
    if (seenInSettlement.has(payment.reference) || !sameBiller(payment)) {
      continue;
    }
    if (payment.status === 'completed') {
      differences.push({
        reference: payment.reference,
        differenceType: 'missing_from_settlement',
        settlementAmount: null,
        settlementStatus: null,
        paylinkAmount: payment.amount,
        paylinkStatus: payment.status,
        detail:
          'PayLink completed this payment but the settlement file ' +
          'does not list it',
      });
    } else if (payment.status === 'unknown') {
      differences.push({
        reference: payment.reference,
        differenceType: 'missing_from_settlement',
        settlementAmount: null,
        settlementStatus: null,
        paylinkAmount: payment.amount,
        paylinkStatus: payment.status,
        detail:
          'Unknown payment is absent from its biller settlement file; ' +
          'reconciliation resolves it as failed and releases the hold',
      });
      resolutions.push({
        reference: payment.reference,
        outcome: 'failed',
        reason: 'missing_from_settlement',
      });
    }
  }

  return {
    settlementCount: settlement.length,
    matchedCount,
    differences,
    resolutions,
  };
}
