// Pure helpers with no cache/env imports, so services and tests can
// validate keys without dragging in Redis configuration.

// Bound the key so a huge header cannot blow up the cache key or the
// database row; overlong keys are a clean 400, never a 500.
export const MAX_IDEMPOTENCY_KEY_LENGTH = 128;

export function isValidIdempotencyKey(key: string): boolean {
  const trimmed = key.trim();
  return trimmed.length > 0 && trimmed.length <= MAX_IDEMPOTENCY_KEY_LENGTH;
}
