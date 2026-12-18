import { describe, expect, it } from 'vitest';
import { asArray, isMoney, money, newIdempotencyKey } from './format';

describe('format helpers', () => {
  it('validates exact money strings', () => {
    expect(isMoney('200.00')).toBe(true);
    expect(isMoney('0')).toBe(false);
    expect(isMoney('10.999')).toBe(false);
    expect(isMoney('-5')).toBe(false);
  });
  it('formats EGP and normalizes arrays', () => {
    expect(money('297.5')).toContain('297.50');
    expect(asArray({ data: [1, 2] })).toEqual([1, 2]);
    expect(asArray(null)).toEqual([]);
  });
  it('creates distinct idempotency keys', () => {
    expect(newIdempotencyKey()).not.toBe(newIdempotencyKey());
  });
});
