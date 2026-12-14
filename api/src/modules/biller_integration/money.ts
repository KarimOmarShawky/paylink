import { BillerIntegrationError } from './integration.errors';

const AMOUNT_PATTERN = /^(0|[1-9]\d*)(\.\d{1,2})?$/;

/** Convert a non-negative EGP decimal string to integer piastres exactly. */
export function egpToPiastres(value: string): string {
  if (!AMOUNT_PATTERN.test(value)) {
    throw new BillerIntegrationError('Invalid EGP amount', 'INVALID_AMOUNT');
  }
  const [whole, fraction = ''] = value.split('.');
  return (BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'))).toString();
}

/** Convert integer piastres to a normalized EGP decimal string. */
export function piastresToEgp(value: string | bigint): string {
  const raw = String(value);
  if (!/^(0|[1-9]\d*)$/.test(raw)) {
    throw new BillerIntegrationError('Invalid piastres amount', 'INVALID_PIASTRES');
  }
  const amount = BigInt(raw);
  const whole = amount / 100n;
  const fraction = (amount % 100n).toString().padStart(2, '0');
  return `${whole}.${fraction}`;
}

/** Normalize an EGP decimal string to exactly two decimal places. */
export function normalizeEgp(value: string): string {
  return piastresToEgp(egpToPiastres(value.trim()));
}

/** Add two EGP decimal strings exactly (integer piastres, never floats). */
export function addEgp(a: string, b: string): string {
  return piastresToEgp(BigInt(egpToPiastres(a.trim())) + BigInt(egpToPiastres(b.trim())));
}
