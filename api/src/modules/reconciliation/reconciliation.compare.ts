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
// - Unknown absent from its biller's complete file for the Cairo
//   date it was created -> Failed, but only when the caller passes
//   resolveMissingUnknown (complete, non-empty file for a past
//   settlement date). Otherwise absence is only flagged: a file for
//   today, an empty file or an unattested file does not prove the
//   biller never received the money. The repository only supplies
//   in-scope missing payments, plus every payment named by the file
//   so biller mismatches can be flagged.
// - A payment settled from this file is counted in resolvedCount,
//   never also as a difference, so the report counts do not overlap.
// - Completed missing from the file, refunded/failed listed paid,
//   amount/biller mismatches and duplicates stay differences. In
//   particular Hard Case 7 (failed listed paid) is never auto-fixed.
export interface CompareSettlementOptions {
  resolveMissingUnknown?: boolean;
}

export function compareSettlement(
  billerCode: string,
  settlement: SettlementEntry[],
  paylinkPayments: PayLinkPaymentSnapshot[],
  options: CompareSettlementOptions = {},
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
      if (options.resolveMissingUnknown) {
        // Counted once, as resolved; not also as a difference. If
        // Payment Processing cannot settle it under locks, the
        // service adds the difference then.
        resolutions.push({
          reference: payment.reference,
          outcome: 'failed',
          reason: 'missing_from_settlement',
        });
      } else {
        differences.push({
          reference: payment.reference,
          differenceType: 'missing_from_settlement',
          settlementAmount: null,
          settlementStatus: null,
          paylinkAmount: payment.amount,
          paylinkStatus: payment.status,
          detail:
            'Unknown payment is absent from this settlement file, but ' +
            'absence does not resolve it here: missing-Unknown ' +
            'resolution needs a complete, non-empty file for a past ' +
            'settlement date, so the hold stays until then',
        });
      }
    }
  }

  return {
    settlementCount: settlement.length,
    matchedCount,
    differences,
    resolutions,
  };
}
