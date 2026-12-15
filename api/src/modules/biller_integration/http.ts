import { BillerIntegrationError, BillerTimeoutError, BillerUnknownOutcomeError } from './integration.errors';

export const DEFAULT_TIMEOUT_MS = 10_000; // NFR-7: silent for 10s => payment Unknown

export interface HttpResponse<T> {
  status: number;
  data: T;
  headers: Headers;
}

async function request<T>(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  parse: (response: Response) => Promise<T>,
  sideEffect: boolean,
): Promise<HttpResponse<T>> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal });
    const data = await parse(response);
    if (!response.ok) {
      throw new BillerIntegrationError(
        `Provider returned HTTP ${response.status}`,
        `HTTP_${response.status}`,
        data,
      );
    }
    return { status: response.status, data, headers: response.headers };
  } catch (error) {
    if (error instanceof BillerIntegrationError) throw error;
    if (controller.signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
      // Once a payment request may have reached the provider, its outcome is not safely known.
      if (sideEffect) {
        throw new BillerUnknownOutcomeError('Payment request timed out; reconcile before retrying', error);
      }
      throw new BillerTimeoutError('Inquiry request timed out', error);
    }
    throw new BillerIntegrationError('Network or response parsing error', 'NETWORK_ERROR', error);
  } finally {
    clearTimeout(timer);
  }
}

export function postJson<T>(
  url: string,
  body: unknown,
  headers: Record<string, string> = {},
  timeoutMs = DEFAULT_TIMEOUT_MS,
  /** true for payments: a timeout then means the outcome is Unknown. false for read-only inquiries. */
  sideEffect = true,
): Promise<HttpResponse<T>> {
  return request<T>(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  }, timeoutMs, async (response) => response.json() as Promise<T>, sideEffect);
}

export function postXml<T = string>(
  url: string,
  body: string,
  headers: Record<string, string> = {},
  timeoutMs = DEFAULT_TIMEOUT_MS,
  /** true for payments: a timeout then means the outcome is Unknown. false for read-only inquiries. */
  sideEffect = true,
): Promise<HttpResponse<T>> {
  return request<T>(url, {
    method: 'POST',
    headers: { 'content-type': 'text/xml; charset=utf-8', ...headers },
    body,
  }, timeoutMs, async (response) => await response.text() as T, sideEffect);
}
