export class BillerIntegrationError extends Error {
  constructor(
    message: string,
    public readonly providerCode?: string,
    public readonly cause?: unknown,
  ) {
    super(message);
    this.name = 'BillerIntegrationError';
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class BillerTimeoutError extends BillerIntegrationError {
  constructor(message = 'Biller request timed out', cause?: unknown) {
    super(message, 'TIMEOUT', cause);
    this.name = 'BillerTimeoutError';
  }
}

export class BillerUnknownOutcomeError extends BillerIntegrationError {
  constructor(message = 'Biller outcome is unknown; reconciliation is required', cause?: unknown) {
    super(message, 'UNKNOWN_OUTCOME', cause);
    this.name = 'BillerUnknownOutcomeError';
  }
}
