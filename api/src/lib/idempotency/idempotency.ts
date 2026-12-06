import { NextFunction, Request, Response } from 'express';
import { cacheProvider } from '../cache/init';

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
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Idempotency middleware (FR-10).
 *
 * The first request with a given Idempotency-Key runs normally and its
 * successful (2xx) response is stored. Repeating the same key on the same
 * method + path replays the stored response with its original status code
 * instead of running the handler again, so a retried request never has a
 * second effect (for example, never charges twice).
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

    const key = `idempotency:${req.method}:${req.path}:${idempotencyKey.trim()}`;

    try {
      const cached = await cacheProvider.get(key);
      if (cached) {
        const stored = JSON.parse(cached) as StoredResponse;
        res.status(stored.statusCode).json(stored.body);
        return;
      }
    } catch {
      // Cache is down: continue normally instead of failing the request.
    }

    const originalJson = res.json.bind(res);
    res.json = (body: unknown) => {
      // Only store successful responses. An error response must not block
      // the client from retrying the same key after fixing the problem.
      if (res.statusCode >= 200 && res.statusCode < 300) {
        const stored: StoredResponse = { statusCode: res.statusCode, body };
        cacheProvider
          .set(key, JSON.stringify(stored), ttl)
          .catch(() => undefined);
      }
      return originalJson(body);
    };

    next();
  };
};
