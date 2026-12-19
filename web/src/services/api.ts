import type { Balance, JsonRecord, LedgerEntry, Limits, Payment, Refund, User } from '../lib/types';
import { newIdempotencyKey } from '../lib/format';

const base = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.replace(/\/$/, '') || '/api';
let token: string | null = sessionStorage.getItem('paylink.token');
export const setToken = (value: string | null) => { token = value; if (value) sessionStorage.setItem('paylink.token', value); else sessionStorage.removeItem('paylink.token'); };
export const getToken = () => token;

export class ApiError extends Error { constructor(message: string, public status: number) { super(message); } }

async function request<T>(path: string, options: RequestInit = {}, idempotent = false): Promise<T> {
  const headers = new Headers(options.headers);
  headers.set('Content-Type', 'application/json');
  if (token) headers.set('Authorization', `Bearer ${token}`);
  if (idempotent) headers.set('Idempotency-Key', newIdempotencyKey());
  let response: Response;
  try { response = await fetch(`${base}${path}`, { ...options, headers }); }
  catch { throw new ApiError('Cannot reach the PayLink API. Check that the backend is running.', 0); }
  const body = await response.text();
  let data: unknown = null;
  try { data = body ? JSON.parse(body) : null; } catch { data = body; }
  if (!response.ok) {
    const message = (data as { message?: string })?.message || `Request failed (${response.status})`;
    if (response.status === 401) setToken(null);
    throw new ApiError(message, response.status);
  }
  return data as T;
}
const post = <T>(path: string, body?: unknown, idempotent = false) => request<T>(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) }, idempotent);
const patch = <T>(path: string, body: unknown, idempotent = false) => request<T>(path, { method: 'PATCH', body: JSON.stringify(body) }, idempotent);

export const api = {
  health: () => request<{ status: string }>('/health'),
  register: (body: JsonRecord) => post<User>('/users/register', body, true),
  login: (email: string, password: string) => post<{ accessToken: string; user: User }>('/users/login', { email, password }),
  balance: (userId: string) => request<{ balance: Balance }>(`/wallets/${userId}/balance`),
  history: (userId: string, limit = 50) => request<LedgerEntry[]>(`/wallets/${userId}/history?limit=${limit}`),
  topup: (userId: string, amount: string, method: string) => post<{ balance: Balance }>(`/wallets/${userId}/topup`, { amount, method }, true),
  catalog: () => request<unknown>('/billers/catalog'),
  inquiry: (body: JsonRecord) => post<JsonRecord>('/billers/inquiry', body),
  calculateFee: (body: JsonRecord) => post<JsonRecord>('/fees/calculate', body),
  pay: (body: JsonRecord) => post<Payment>('/payments', body, true),
  payment: (reference: string) => request<Payment>(`/payments/${encodeURIComponent(reference)}`),
  resolvePayment: (reference: string, outcome: 'completed' | 'failed') => post<Payment>(`/payments/${encodeURIComponent(reference)}/resolve`, { outcome }),
  notifications: (userId: string) => request<unknown>(`/notifications/user/${userId}`),
  undelivered: () => request<unknown>('/notifications/undelivered'),
  retryNotification: (id: string) => post<JsonRecord>(`/notifications/${id}/retry`),
  limits: () => request<Limits>('/limits'),
  updateLimits: (body: Partial<Limits>) => patch<Limits>('/limits', body),
  dailyTotals: (date: string) => request<JsonRecord>(`/admin/daily-totals?date=${encodeURIComponent(date)}`),
  feeRules: () => request<JsonRecord[]>('/fees/rules'),
  updateFeeRule: (id: string, body: JsonRecord) => patch<JsonRecord>(`/fees/rules/${id}`, body),
  promotions: () => request<JsonRecord[]>('/fees/promotions'),
  createPromotion: (body: JsonRecord) => post<JsonRecord>('/fees/promotions', body),
  billers: () => request<unknown>('/billers'),
  createBiller: (body: JsonRecord) => post<JsonRecord>('/billers', body),
  refunds: (status = '') => request<Refund[]>(`/refunds?limit=50${status ? `&status=${status}` : ''}`),
  requestRefund: (paymentId: string, reason: string) => post<Refund>('/refunds', { paymentId, reason: reason || undefined }, true),
  reviewRefund: (id: string, body: JsonRecord) => patch<Refund>(`/refunds/${id}/review`, body, true),
  user: (id: string) => request<User>(`/users/${id}`),
  upgradeUser: (id: string) => post<User>(`/users/${id}/upgrade`),
  blockUser: (id: string, reason: string) => post<User>(`/users/${id}/block`, { reason }),
  unblockUser: (id: string) => post<User>(`/users/${id}/unblock`),
  auditLogs: (query = '') => request<JsonRecord[]>(`/audit-logs?limit=50${query}`),
  reconciliationReports: () => request<JsonRecord[]>('/reconciliation/reports?limit=50'),
  reconciliationReport: (id: string) => request<JsonRecord>(`/reconciliation/reports/${id}`),
};
