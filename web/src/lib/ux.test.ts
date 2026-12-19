import { describe, expect, it } from 'vitest';
import { canExecutePayment, catalogRowForBiller, catalogSelection, catalogServiceCode, navGroupsForRole, nextBestAction, notificationFilterMatches, notificationStatusLabel, paymentFingerprint, primaryNavForRole } from './ux';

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


describe('biller catalog service mapping', () => {
  it('reads the nested service_type returned by the live catalog', () => {
    expect(catalogServiceCode({ code: 'ELECTROCO', services: [{ service_type: 'electricity', is_active: true }] })).toBe('electricity');
    expect(catalogServiceCode({ code: 'AQUACO', services: [{ service_type: 'water', is_active: true }] })).toBe('water');
    expect(catalogServiceCode({ code: 'TOPUPNET', services: [{ service_type: 'mobile_topup', is_active: true }] })).toBe('mobile_topup');
  });

  it('prefers an active nested service and still accepts flat catalog rows', () => {
    expect(catalogServiceCode({ services: [{ service_type: 'old', is_active: false }, { service_type: 'electricity', is_active: true }] })).toBe('electricity');
    expect(catalogServiceCode({ serviceType: 'water' })).toBe('water');
  });

  it('selects biller and service together so switching cannot keep electricity', () => {
    const catalog = [
      { code: 'AQUACO', services: [{ service_type: 'water', is_active: true }] },
      { code: 'ELECTROCO', services: [{ service_type: 'electricity', is_active: true }] },
      { code: 'TOPUPNET', services: [{ service_type: 'mobile_topup', is_active: true }] },
    ];
    expect(catalogSelection(catalog[0])).toEqual({ billerCode: 'aquaco', serviceCode: 'water' });
    expect(catalogSelection(catalog[2])).toEqual({ billerCode: 'topupnet', serviceCode: 'mobile_topup' });
    expect(catalogRowForBiller(catalog, 'AQUACO')).toBe(catalog[0]);
    expect(catalogRowForBiller(catalog, 'topupnet')).toBe(catalog[2]);
  });
});


describe('notification status mapping', () => {
  it('shows backend sent notifications under Delivered', () => {
    expect(notificationFilterMatches('sent', 'delivered')).toBe(true);
    expect(notificationFilterMatches('delivered', 'delivered')).toBe(true);
    expect(notificationStatusLabel('sent')).toBe('delivered');
  });

  it('groups failed and undelivered notifications under Failed', () => {
    expect(notificationFilterMatches('failed', 'failed')).toBe(true);
    expect(notificationFilterMatches('undelivered', 'failed')).toBe(true);
    expect(notificationFilterMatches('pending', 'pending')).toBe(true);
    expect(notificationFilterMatches('sent', 'all')).toBe(true);
  });
});
