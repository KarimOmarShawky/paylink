import { DEFAULT_TIMEOUT_MS } from './http';

export interface BillerIntegrationConfig {
  electroCoBaseUrl: string;
  electroCoHmacSecret: string;
  aquaCoBaseUrl: string;
  aquaCoSoapAction?: string;
  topUpNetBaseUrl: string;
  topUpNetCallbackUrl?: string;
  /** Shared secret TopUpNet must send as x-callback-secret. When unset
   *  (local dev only) callbacks are accepted without it and logged. */
  topUpNetCallbackSecret?: string;
  timeoutMs: number;
}

function opt(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const v = env[name]?.trim();
  return v ? v : undefined;
}

/**
 * Read from process.env on purpose (not lib/config/env.ts): that file is shared and
 * its required() would break every test that does not set these. NFR-9: values live
 * in configuration. Defaults match the docker-compose service names/ports of the mocks.
 */
export function loadBillerIntegrationConfig(env: NodeJS.ProcessEnv = process.env): BillerIntegrationConfig {
  const timeout = Number(opt(env, 'BILLER_TIMEOUT_MS') ?? DEFAULT_TIMEOUT_MS);
  return {
    electroCoBaseUrl: opt(env, 'ELECTROCO_BASE_URL') ?? 'http://localhost:4001',
    electroCoHmacSecret: opt(env, 'ELECTROCO_HMAC_SECRET') ?? 'dev-only-electroco-secret',
    aquaCoBaseUrl: opt(env, 'AQUACO_BASE_URL') ?? 'http://localhost:4002/soap',
    aquaCoSoapAction: opt(env, 'AQUACO_SOAP_ACTION'),
    topUpNetBaseUrl: opt(env, 'TOPUPNET_BASE_URL') ?? 'http://localhost:4003',
    topUpNetCallbackUrl: opt(env, 'TOPUPNET_CALLBACK_URL'),
    topUpNetCallbackSecret: opt(env, 'TOPUPNET_CALLBACK_SECRET'),
    timeoutMs: Number.isFinite(timeout) && timeout > 0 ? timeout : DEFAULT_TIMEOUT_MS,
  };
}
