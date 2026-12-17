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
    const failedPayment: PayLinkPaymentSnapshot = {
      reference: 'pay_failed',
      amount: '120.00',
      status: 'failed',
      biller_code: 'electroco',
    };

    const result = compareSettlement(
      [{ reference: 'pay_failed', amount: '120.00', status: 'paid' }],
      [failedPayment],
    );

    expect(result.matchedCount).toBe(0);
    expect(result.differences).toEqual([
      expect.objectContaining({
        reference: 'pay_failed',
        differenceType: 'status_mismatch',
        settlementStatus: 'paid',
        paylinkStatus: 'failed',
      }),
    ]);
  });

  it('matches a paid settlement entry with a completed payment', () => {
    const result = compareSettlement(
      [{ reference: 'pay_ok', amount: '350.00', status: 'paid' }],
      [paylink[0] as PayLinkPaymentSnapshot],
    );
    expect(result.matchedCount).toBe(1);
    expect(result.differences).toEqual([]);
  });

  it('flags refunded and unknown payments the biller lists as paid', () => {
    const result = compareSettlement(
      [
        { reference: 'pay_refunded', amount: '100.00', status: 'paid' },
        { reference: 'pay_unknown', amount: '50.00', status: 'paid' },
      ],
      paylink,
    );
    const flagged = result.differences
      .filter((d) => d.differenceType === 'status_mismatch')
      .map((d) => d.reference)
      .sort();
    expect(flagged).toEqual(['pay_refunded', 'pay_unknown']);
    expect(result.matchedCount).toBe(0);
  });

  it('flags unknown references, amount mismatch, duplicates and missing', () => {
    const result = compareSettlement(
      [
        { reference: 'pay_ghost', amount: '10.00', status: 'paid' },
        { reference: 'pay_amount', amount: '199.00', status: 'paid' },
        { reference: 'pay_ok', amount: '350.00', status: 'paid' },
        { reference: 'pay_ok', amount: '350.00', status: 'paid' },
      ],
      paylink,
    );
    const types = result.differences.map(
      (d) => `${d.reference}:${d.differenceType}`,
    );
    expect(types).toContain('pay_ghost:unknown_reference');
    expect(types).toContain('pay_amount:amount_mismatch');
    expect(types).toContain('pay_ok:duplicate_in_settlement');
    expect(types).toContain('pay_missing:missing_from_settlement');
    expect(result.matchedCount).toBe(1);
    expect(result.settlementCount).toBe(4);
  });

  it('treats equal amounts with different formatting as equal', () => {
    const result = compareSettlement(
      [{ reference: 'pay_ok', amount: '350', status: 'paid' }],
      [paylink[0] as PayLinkPaymentSnapshot],
    );
    expect(result.matchedCount).toBe(1);
  });
});