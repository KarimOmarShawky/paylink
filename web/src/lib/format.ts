export const money = (value: unknown) => {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? `${n.toLocaleString('en-EG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} EGP` : `${String(value)} EGP`;
};
export const dateTime = (value?: string) => value ? new Intl.DateTimeFormat('en-EG', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value)) : '—';
export const isMoney = (value: string) => /^(0|[1-9][0-9]*)(\.[0-9]{1,2})?$/.test(value.trim()) && Number(value) > 0;
export const newIdempotencyKey = () => globalThis.crypto?.randomUUID?.() ?? `paylink-${Date.now()}-${Math.random().toString(16).slice(2)}`;
export const asArray = <T,>(value: unknown): T[] => Array.isArray(value) ? value as T[] : Array.isArray((value as { data?: unknown })?.data) ? (value as { data: T[] }).data : [];
export const text = (value: unknown, fallback = '—') => value === null || value === undefined || value === '' ? fallback : String(value);
