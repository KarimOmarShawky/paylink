import type { Role } from './types';

export type NavIcon = 'home' | 'wallet' | 'pay' | 'activity' | 'bell' | 'agent' | 'support' | 'admin' | 'reports';
export interface NavItem { to: string; label: string; icon: NavIcon; roles?: Role[] }
export interface NavGroup { label: string; items: NavItem[] }

/**
 * Information architecture follows the user's job, not the backend modules:
 * money first, then role work queues, then system control.
 */
export const NAV_GROUPS: NavGroup[] = [
  {
    label: 'Money',
    items: [
      { to: '/app', label: 'Overview', icon: 'home' },
      { to: '/app/wallet', label: 'Wallet', icon: 'wallet' },
      { to: '/app/pay', label: 'Pay a bill', icon: 'pay' },
      { to: '/app/activity', label: 'Activity', icon: 'activity' },
      { to: '/app/notifications', label: 'Notifications', icon: 'bell' },
    ],
  },
  {
    label: 'Work queues',
    items: [
      { to: '/app/agent', label: 'Agent desk', icon: 'agent', roles: ['agent', 'admin'] },
      { to: '/app/support', label: 'Support queue', icon: 'support', roles: ['support', 'admin'] },
    ],
  },
  {
    label: 'Control',
    items: [
      { to: '/app/admin', label: 'Administration', icon: 'admin', roles: ['admin'] },
      { to: '/app/reports', label: 'Reports', icon: 'reports', roles: ['support', 'admin'] },
    ],
  },
];

export const navGroupsForRole = (role: Role): NavGroup[] =>
  NAV_GROUPS
    .map((group) => ({ ...group, items: group.items.filter((item) => !item.roles || item.roles.includes(role)) }))
    .filter((group) => group.items.length > 0);

/** The five destinations a thumb should reach without opening a menu. */
export const primaryNavForRole = (role: Role): NavItem[] => {
  const money = NAV_GROUPS[0].items;
  if (role === 'admin') return [money[0], money[2], money[3], NAV_GROUPS[1].items[1], NAV_GROUPS[2].items[0]];
  if (role === 'support') return [money[0], money[3], money[4], NAV_GROUPS[1].items[1], NAV_GROUPS[2].items[1]];
  if (role === 'agent') return [money[0], money[1], NAV_GROUPS[1].items[0], money[3], money[4]];
  return money;
};

export type PaymentStep = 'details' | 'review' | 'done';

/** A payment may only execute after a fee preview for the exact current form. */
export const canExecutePayment = (input: {
  valid: boolean;
  previewFingerprint: string | null;
  currentFingerprint: string;
  busy: boolean;
}) => input.valid && !input.busy && input.previewFingerprint !== null && input.previewFingerprint === input.currentFingerprint;

export const paymentFingerprint = (form: {
  billerCode: string;
  serviceCode: string;
  billReference: string;
  amount: string;
}) => [form.billerCode.trim().toLowerCase(), form.serviceCode.trim().toLowerCase(), form.billReference.trim(), form.amount.trim()].join('|');

export const nextBestAction = (available: unknown, held: unknown) => {
  const availableNumber = Number(available ?? 0);
  const heldNumber = Number(held ?? 0);
  if (!Number.isFinite(availableNumber) || availableNumber <= 0) {
    return { label: 'Top up wallet', to: '/app/wallet', reason: 'Your available balance is empty, so a bill payment would be rejected.' };
  }
  if (Number.isFinite(heldNumber) && heldNumber > 0) {
    return { label: 'Review activity', to: '/app/activity', reason: 'Some money is held for a payment in progress. Check its status before paying again.' };
  }
  return { label: 'Pay a bill', to: '/app/pay', reason: 'Your wallet is ready. Preview the fee before PayLink holds the total.' };
};

type CatalogRecord = Record<string, unknown>;

const catalogText = (value: unknown) => typeof value === 'string' ? value.trim() : '';

/**
 * The biller catalog nests each biller's services under `services`, with the
 * fee-rule key in `service_type`. Read that shape first (preferring an active
 * service), then fall back to flat shapes used by older catalog responses.
 */
export const catalogServiceCodes = (row: CatalogRecord): string[] => {
  const services = Array.isArray(row.services) ? row.services as CatalogRecord[] : [];
  const ordered = [...services].sort((a, b) => Number(b.is_active === true || b.isActive === true) - Number(a.is_active === true || a.isActive === true));
  const codes = ordered
    .map((service) => catalogText(service.service_type ?? service.serviceType ?? service.serviceCode ?? service.code))
    .filter(Boolean);
  if (codes.length) return [...new Set(codes)];
  const flat = catalogText(row.serviceCode ?? row.serviceType ?? row.defaultServiceCode);
  return flat ? [flat] : [];
};

export const catalogServiceCode = (row: CatalogRecord): string => catalogServiceCodes(row)[0] ?? '';

export const catalogBillerCode = (row: CatalogRecord): string =>
  catalogText(row.code ?? row.billerCode).toLowerCase();

/**
 * A biller and its fee-rule service are one selection. Returning both together
 * prevents stale pairs such as AQUACO + electricity after switching billers.
 */
export const catalogSelection = (row: CatalogRecord): { billerCode: string; serviceCode: string } => ({
  billerCode: catalogBillerCode(row),
  serviceCode: catalogServiceCode(row),
});

export const catalogRowForBiller = (rows: CatalogRecord[], billerCode: string): CatalogRecord | undefined =>
  rows.find((row) => catalogBillerCode(row) === billerCode.trim().toLowerCase());

export type NotificationFilter = 'all' | 'delivered' | 'pending' | 'failed';

/**
 * Backend notification statuses are pending | sent | failed | undelivered.
 * The UI calls a successfully dispatched notification "Delivered", so `sent`
 * must match that filter instead of looking for a literal `delivered` status.
 */
export const notificationFilterMatches = (status: unknown, filter: NotificationFilter): boolean => {
  if (filter === 'all') return true;
  const normalized = typeof status === 'string' ? status.trim().toLowerCase() : '';
  if (filter === 'delivered') return normalized === 'sent' || normalized === 'delivered';
  if (filter === 'failed') return normalized === 'failed' || normalized === 'undelivered';
  return normalized === filter;
};

export const notificationStatusLabel = (status: unknown): string => {
  const normalized = typeof status === 'string' ? status.trim().toLowerCase() : '';
  if (normalized === 'sent') return 'delivered';
  return normalized;
};
