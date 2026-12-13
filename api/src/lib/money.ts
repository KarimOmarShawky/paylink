// Exact decimal money math on strings, in piasters, with BigInt. No floats.
export function toPiasters(amount: string): bigint {
  const [whole, fraction = ''] = amount.split('.');
  return BigInt(whole) * 100n + BigInt((fraction + '00').slice(0, 2));
}

export function fromPiasters(piasters: bigint): string {
  const sign = piasters < 0n ? '-' : '';
  const absolute = piasters < 0n ? -piasters : piasters;
  return `${sign}${absolute / 100n}.${String(absolute % 100n).padStart(2, '0')}`;
}

export function negateMoney(amount: string): string {
  return fromPiasters(-toPiasters(amount));
}
