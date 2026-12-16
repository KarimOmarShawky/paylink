import { toPiasters } from '../../lib/money';
import {
  PayLinkPaymentSnapshot,
  ReconciliationDifference,
  ReconciliationResult,
  SettlementEntry,
} from './reconciliation.model';

// Pure comparison (FR-26, hard case 7). It only flags differences
// for support to review: it never completes, fails or refunds a
// payment by itself. In particular a payment PayLink holds as
// Unknown that the settlement file lists as paid is flagged as a
// status_mismatch, and a payment PayLink refunded that the biller
// lists as paid is flagged too, because money may have moved twice.
export function compareSettlement(
  settlement: SettlementEntry[],
  paylinkPayments: PayLinkPaymentSnapshot[],
): ReconciliationResult {
  const differences: ReconciliationDifference[] = [];
  const byReference = new Map(
    paylinkPayments.map((payment) => [payment.reference, payment]),
  );
  const seenInSettlement = new Set<string>();
  let matchedCount = 0;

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
    if (toPiasters(entry.amount) !== toPiasters(payment.amount)) {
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

    const settlementPaid = entry.status === 'paid';
    const paylinkPaid = payment.status === 'completed';
    if (settlementPaid !== paylinkPaid) {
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

  // Completed PayLink payments the biller never listed: PayLink
  // charged the customer but has no proof the biller received it.
  for (const payment of paylinkPayments) {
    if (
      payment.status === 'completed' &&
      !seenInSettlement.has(payment.reference)
    ) {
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
    }
  }

  return {
    settlementCount: settlement.length,
    matchedCount,
    differences,
  };
}
