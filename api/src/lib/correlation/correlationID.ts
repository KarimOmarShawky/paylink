import crypto from 'crypto';
import { NextFunction, Request, Response } from 'express';

// Request type used across the app after this middleware runs.
export type AppRequest = Request & { correlationId?: string };

const MAX_CORRELATION_ID_LENGTH = 128;

export const generateCorrelationId = (
  req: AppRequest,
  res: Response,
  next: NextFunction,
): void => {
  // Reuse the client's id when sent, so one trace spans services.
  // Ignore empty or oversized values and generate a fresh id instead.
  const incoming = req.headers['x-correlation-id'];
  const correlationId =
    typeof incoming === 'string' &&
    incoming.trim().length > 0 &&
    incoming.length <= MAX_CORRELATION_ID_LENGTH
      ? incoming.trim()
      : crypto.randomUUID();

  req.correlationId = correlationId;
  res.setHeader('X-Correlation-ID', correlationId);
  next();
};
