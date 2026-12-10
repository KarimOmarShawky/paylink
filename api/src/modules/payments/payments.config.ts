// FR-18 limits. These belong in configuration (FR-24) once the settings
// module exists; they live in one place until then.
export const PAYMENT_LIMITS = {
  minAmount: '5.00',
  maxAmount: '10000.00',
  basicDailyLimit: '5000.00',
  verifiedDailyLimit: '30000.00',
} as const;
