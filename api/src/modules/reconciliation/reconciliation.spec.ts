import { compareSettlement } from './reconciliation.compare';
import { PayLinkPaymentSnapshot } from './reconciliation.model';

const paylink: PayLinkPaymentSnapshot[] = [
  { reference: 'pay_ok', amount: '350.00', status: 'completed', biller_code: 'electroco' },
  { reference: 'pay_refunded', amount: '100.00', status: 'refunded', biller_code: 'electroco' },
  { reference: 'pay_unknown', amount: '50.00', status: 'unknown', biller_code: 'electroco' },
  { reference: 'pay_missing', amount: '75.00', status: 'completed', biller_code: 'electroco' },
  { reference: 'pay_amount', amount: '200.00', status: 'completed', biller_code: 'electroco' },
];

describe('compareSettlement (FR-26, hard case 7)', () => {
  it('flags Hard Case 7: settlement says paid while PayLink says failed', () => {
    const result = compareSettlement(
      'electroco',
      [{ reference: 'pay_failed', amount: '120.00', status: 'paid' }],
      [{ reference: 'pay_failed', amount: '120.00', status: 'failed', biller_code: 'electroco' }],
    );
    expect(result.matchedCount).toBe(0);
    expect(result.resolutions).toEqual([]);
    expect(result.differences).toEqual([
      expect.objectContaining({
        reference: 'pay_failed',
        differenceType: 'status_mismatch',
        settlementStatus: 'paid',
        paylinkStatus: 'failed',
      }),
    ]);
  });

  it('matches paid/completed and failed/refunded', () => {
    const result = compareSettlement(
      'Electroco',
      [
        { reference: 'pay_ok', amount: '350', status: 'paid' },
        { reference: 'pay_refunded', amount: '100.00', status: 'failed' },
      ],
      [paylink[0]!, paylink[1]!],
    );
    expect(result.matchedCount).toBe(2);
    expect(result.differences).toEqual([]);
    expect(result.resolutions).toEqual([]);
  });

  it('resolves Unknown paid to completed and Unknown failed to failed, never matched', () => {
    const paid = compareSettlement(
      'electroco',
      [{ reference: 'pay_unknown', amount: '50.00', status: 'paid' }],
      [paylink[2]!],
    );
    expect(paid.matchedCount).toBe(0);
    expect(paid.differences).toEqual([]);
    expect(paid.resolutions).toEqual([
      expect.objectContaining({ outcome: 'completed', reason: 'settlement_paid' }),
    ]);

    const failed = compareSettlement(
      'electroco',
      [{ reference: 'pay_unknown', amount: '50.00', status: 'failed' }],
      [paylink[2]!],
    );
    expect(failed.matchedCount).toBe(0);
    expect(failed.differences).toEqual([]);
    expect(failed.resolutions).toEqual([
      expect.objectContaining({ outcome: 'failed', reason: 'settlement_failed' }),
    ]);
  });

  it('resolves in-scope Unknown missing only when the caller proves a complete past-day file', () => {
    const gated = compareSettlement('electroco', [], [paylink[2]!], {
      resolveMissingUnknown: true,
    });
    expect(gated.resolutions).toEqual([
      expect.objectContaining({ outcome: 'failed', reason: 'missing_from_settlement' }),
    ]);
    // Resolved payments are not also counted as differences.
    expect(gated.differences).toEqual([]);

    const ungated = compareSettlement('electroco', [], [paylink[2]!]);
    expect(ungated.resolutions).toEqual([]);
    expect(ungated.differences).toEqual([
      expect.objectContaining({ differenceType: 'missing_from_settlement' }),
    ]);
  });

  it('does not resolve Unknown on amount or biller mismatch', () => {
    const amount = compareSettlement(
      'electroco',
      [{ reference: 'pay_unknown', amount: '49.00', status: 'paid' }],
      [paylink[2]!],
    );
    expect(amount.resolutions).toEqual([]);
    expect(amount.differences.map((d) => d.differenceType)).toContain('amount_mismatch');

    const biller = compareSettlement(
      'aquaco',
      [{ reference: 'pay_unknown', amount: '50.00', status: 'paid' }],
      [paylink[2]!],
    );
    expect(biller.resolutions).toEqual([]);
    expect(biller.differences.map((d) => d.differenceType)).toContain('biller_mismatch');
  });

  it('flags refunded listed paid, unknown references, duplicates and completed missing', () => {
    const result = compareSettlement(
      'electroco',
      [
        { reference: 'pay_refunded', amount: '100.00', status: 'paid' },
        { reference: 'pay_ghost', amount: '10.00', status: 'paid' },
        { reference: 'pay_ok', amount: '350.00', status: 'paid' },
        { reference: 'pay_ok', amount: '350.00', status: 'paid' },
      ],
      paylink,
    );
    const types = result.differences.map((d) => `${d.reference}:${d.differenceType}`);
    expect(types).toContain('pay_refunded:status_mismatch');
    expect(types).toContain('pay_ghost:unknown_reference');
    expect(types).toContain('pay_ok:duplicate_in_settlement');
    expect(types).toContain('pay_missing:missing_from_settlement');
    expect(result.matchedCount).toBe(1);
    expect(result.settlementCount).toBe(4);
  });
});
