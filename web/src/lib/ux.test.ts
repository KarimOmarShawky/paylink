import { describe, expect, it } from 'vitest';
import { canExecutePayment, navGroupsForRole, nextBestAction, paymentFingerprint, primaryNavForRole } from './ux';

describe('information architecture', () => {
  it('keeps customer navigation to money tasks only', () => {
    expect(navGroupsForRole('customer').map((group) => group.label)).toEqual(['Money']);
    expect(primaryNavForRole('customer')).toHaveLength(5);
  });

  it('puts work queues before system control for admin', () => {
    expect(navGroupsForRole('admin').map((group) => group.label)).toEqual(['Money', 'Work queues', 'Control']);
    expect(primaryNavForRole('admin').map((item) => item.label)).toContain('Support queue');
  });
});

describe('payment safety', () => {
  const form = { billerCode: 'electroco', serviceCode: 'electricity', billReference: '123', amount: '200.00' };

  it('requires a preview for the exact current payment', () => {
    const fingerprint = paymentFingerprint(form);
    expect(canExecutePayment({ valid: true, previewFingerprint: fingerprint, currentFingerprint: fingerprint, busy: false })).toBe(true);
    expect(canExecutePayment({ valid: true, previewFingerprint: fingerprint, currentFingerprint: paymentFingerprint({ ...form, amount: '201.00' }), busy: false })).toBe(false);
    expect(canExecutePayment({ valid: true, previewFingerprint: null, currentFingerprint: fingerprint, busy: false })).toBe(false);
  });

  it('guides an empty wallet to top-up before payment', () => {
    expect(nextBestAction('0.00', '0.00').to).toBe('/app/wallet');
    expect(nextBestAction('500.00', '202.50').to).toBe('/app/activity');
    expect(nextBestAction('500.00', '0.00').to).toBe('/app/pay');
  });
});
