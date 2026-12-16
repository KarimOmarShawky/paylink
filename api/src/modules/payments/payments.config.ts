
// Payment configuration (FR-18 limits, NFR-7 timeout, NFR-9
// configurability). Every operational value lives here and can be
// changed through environment variables with no code change; the
// defaults are the values fixed by the brief.
export interface PaymentConfig {
  minAmount: string;
  maxAmount: string;
  basicDailyLimit: string;
  verifiedDailyLimit: string;
  // NFR-7: a biller that does not answer within this time makes the
  // payment Unknown with the money still held.
  billerTimeoutMs: number;
  // A payment still in sent_to_biller after this long is treated as
  // stuck (process died / biller call hung) and moved to Unknown by
  // the recovery sweep so the hold is never stranded forever.
  stuckSentToBillerMs: number;
  // Unknown re-query delays, counted from the moment the payment
  // became Unknown (brief: after 1, 5 and 15 minutes).
  unknownRequeryDelaysMinutes: number[];
  // How often the recovery / re-query sweep runs.
  recoverySweepIntervalMs: number;
  recoverySchedulerEnabled: boolean;
  statusRetryAttempts: number;
  statusRetryDelayMs: number;
  statusRetryableErrorCodes: string[];
  // FR-19 velocity rule: more than velocityMaxPayments payments in
  // velocityWindowSeconds blocks the account for velocityBlockMinutes.
  velocityMaxPayments: number;
  velocityWindowSeconds: number;
  velocityBlockMinutes: number;
}

function moneyValue(
  source: NodeJS.ProcessEnv,
  name: string,
  fallback: string,
): string {
  const value = source[name]?.trim();
  if (!value) return fallback;
  if (!/^(0|[1-9]\d{0,16})(\.\d{1,2})?$/.test(value)) {
    throw new Error(`${name} must be a valid decimal amount, got "${value}"`);
  }
  return value;
}

function positiveIntValue(
  source: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
): number {
  const value = source[name]?.trim();
  if (!value) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive integer, got "${value}"`);
  }
  return parsed;
}

function delaysValue(
  source: NodeJS.ProcessEnv,
  name: string,
  fallback: number[],
): number[] {
  const value = source[name]?.trim();
  if (!value) return fallback;
  const parsed = value.split(',').map((part) => Number(part.trim()));
  if (parsed.some((delay) => !Number.isFinite(delay) || delay <= 0)) {
    throw new Error(
      `${name} must be comma-separated positive minutes, got "${value}"`,
    );
  }
  return parsed;
}

export function loadPaymentConfig(
  source: NodeJS.ProcessEnv = process.env,
): PaymentConfig {
  return {
    minAmount: moneyValue(source, 'PAYMENT_MIN_AMOUNT', '5.00'),
    maxAmount: moneyValue(source, 'PAYMENT_MAX_AMOUNT', '10000.00'),
    basicDailyLimit: moneyValue(source, 'PAYMENT_BASIC_DAILY_LIMIT', '5000.00'),
    verifiedDailyLimit: moneyValue(
      source,
      'PAYMENT_VERIFIED_DAILY_LIMIT',
      '30000.00',
    ),
    billerTimeoutMs: positiveIntValue(source, 'BILLER_TIMEOUT_MS', 10_000),
    stuckSentToBillerMs: positiveIntValue(
      source,
      'PAYMENT_STUCK_SENT_TO_BILLER_MS',
      60_000,
    ),
    unknownRequeryDelaysMinutes: delaysValue(
      source,
      'PAYMENT_UNKNOWN_REQUERY_DELAYS_MINUTES',
      [1, 5, 15],
    ),
    recoverySweepIntervalMs: positiveIntValue(
      source,
      'PAYMENT_RECOVERY_SWEEP_INTERVAL_MS',
      30_000,
    ),
    statusRetryAttempts: positiveIntValue(
      source,
      'PAYMENT_STATUS_RETRY_ATTEMPTS',
      3,
    ),
    statusRetryDelayMs: positiveIntValue(
      source,
      'PAYMENT_STATUS_RETRY_DELAY_MS',
      100,
    ),
    statusRetryableErrorCodes: (
      source.PAYMENT_STATUS_RETRYABLE_ERROR_CODES ??
      'ECONNRESET,ECONNREFUSED,ETIMEDOUT,EAI_AGAIN,ENETUNREACH,EHOSTUNREACH'
    )
      .split(',')
      .map((code) => code.trim())
      .filter(Boolean),
    velocityMaxPayments: positiveIntValue(
      source,
      'PAYMENT_VELOCITY_MAX_PAYMENTS',
      5,
    ),
    velocityWindowSeconds: positiveIntValue(
      source,
      'PAYMENT_VELOCITY_WINDOW_SECONDS',
      60,
    ),
    velocityBlockMinutes: positiveIntValue(
      source,
      'PAYMENT_VELOCITY_BLOCK_MINUTES',
      10,
    ),
    recoverySchedulerEnabled:
      source.PAYMENT_RECOVERY_SCHEDULER?.trim().toLowerCase() !== 'false' &&
      source.NODE_ENV !== 'test',
  };
}

export const PAYMENT_CONFIG: PaymentConfig = loadPaymentConfig();

// Kept for existing imports; derived from configuration, not hardcoded
// in the payment flow.
export const PAYMENT_LIMITS = {
  minAmount: PAYMENT_CONFIG.minAmount,
  maxAmount: PAYMENT_CONFIG.maxAmount,
  basicDailyLimit: PAYMENT_CONFIG.basicDailyLimit,
  verifiedDailyLimit: PAYMENT_CONFIG.verifiedDailyLimit,
} as const;
