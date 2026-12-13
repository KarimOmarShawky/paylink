import { createHash } from 'crypto';
import { NextFunction, Request, Response } from 'express';
import type { AuthRequest } from '../auth/auth.middleware';
import { cacheProvider } from '../cache/init';
import {
  isValidIdempotencyKey,
  MAX_IDEMPOTENCY_KEY_LENGTH,
} from './idempotency-key';

interface IdempotencyOptions {
  // How long the stored response is kept, in seconds.
  ttl?: number;
  // When true, requests without an Idempotency-Key header are rejected
  // with 400. Use this on payment endpoints (FR-10). When false (default),
  // requests without a key simply run normally.
  required?: boolean;
}

interface StoredResponse {
  statusCode: number;
  body: unknown;
  // Hash of the original request body. The same key with a different
  // body is a client bug and gets 409, never the old response.
  requestHash?: string;
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export {
  isValidIdempotencyKey,
  MAX_IDEMPOTENCY_KEY_LENGTH,
} from './idempotency-key';

// The cache key is bound to the authenticated user. Without the user
// id every client shared one namespace (the payments path is "/"), so
// a second client reusing a key received the first client's response,
// reference and balance. Unauthenticated routes (register) fall back
// to "anonymous" and rely on the request-body hash below.
export function buildIdempotencyCacheKey(
  userId: string | undefined,
  method: string,
  path: string,
  idempotencyKey: string,
): string {
  return `idempotency:${userId ?? 'anonymous'}:${method}:${path}:${idempotencyKey.trim()}`;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null';
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entryValue]) => entryValue !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries
    .map(
      ([key, entryValue]) =>
        `${JSON.stringify(key)}:${stableStringify(entryValue)}`,
    )
    .join(',')}}`;
}

export function hashRequestBody(body: unknown): string {
  return createHash('sha256')
    .update(stableStringify(body ?? null))
    .digest('hex');
}

/**
 * Idempotency middleware (FR-10).
 *
 * The first request with a given Idempotency-Key runs normally and its
 * successful (2xx) response is stored, scoped to the authenticated
 * user. Repeating the same key with the same body replays the stored
 * response instead of running the handler again, so a retried request
 * never has a second effect (for example, never charges twice). The
 * same key with a different body is rejected with 409.
 */
export const idempotencyMiddleware = (options: IdempotencyOptions = {}) => {
  const ttl = options.ttl ?? 3600;
  const required = options.required ?? false;

  return async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    // Idempotency only matters for requests that change state.
    if (!MUTATING_METHODS.has(req.method)) {
      next();
      return;
    }

    const idempotencyKey = req.headers['idempotency-key'];

    if (typeof idempotencyKey !== 'string' || !idempotencyKey.trim()) {
      if (required) {
        res.status(400).json({
          statusCode: 400,
          status: 'error',
          message: 'Idempotency-Key header is required',
        });
        return;
      }
      next();
      return;
    }

    if (!isValidIdempotencyKey(idempotencyKey)) {
      res.status(400).json({
        statusCode: 400,
        status: 'error',
        message: `Idempotency-Key header must be at most ${MAX_IDEMPOTENCY_KEY_LENGTH} characters`,
      });
      return;
    }

    const userId = (req as AuthRequest).user?.id;
    const key = buildIdempotencyCacheKey(
      userId,
      req.method,
      req.path,
      idempotencyKey,
    );
    const requestHash = hashRequestBody(req.body);

    try {
      const cached = await cacheProvider.get(key);
      if (cached) {
        const stored = JSON.parse(cached) as StoredResponse;
        if (stored.requestHash && stored.requestHash !== requestHash) {
          res.status(409).json({
            statusCode: 409,
            status: 'error',
            message:
              'Idempotency-Key was already used with a different request body',
          });
          return;
        }
        res.status(stored.statusCode).json(stored.body);
        return;
      }
    } catch {
      // Cache is down: continue normally instead of failing the request.
      // The database unique constraint still protects payments.
    }

    const originalJson = res.json.bind(res);
    res.json = (body: unknown) => {
      // Only store successful responses. An error response must not block
      // the client from retrying the same key after fixing the problem.
      if (res.statusCode >= 200 && res.statusCode < 300) {
        const stored: StoredResponse = {
          statusCode: res.statusCode,
          body,
          requestHash,
        };
        cacheProvider
          .set(key, JSON.stringify(stored), ttl)
          .catch(() => undefined);
      }
      return originalJson(body);
    };

    next();
  };
};
