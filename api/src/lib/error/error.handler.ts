import { NextFunction, Request, Response } from 'express';
import { logger } from '../logger/logger.js';

// Express identifies error middleware by its 4 parameters,
// so `_next` must stay even though it is unused here.
type AppRequest = Request & { correlationId?: string };
type AppErrorLike = Error & { statusCode?: number; isOperational?: boolean };

export const globalErrorHandler = (
  err: AppErrorLike,
  req: AppRequest,
  res: Response,
  _next: NextFunction,
): void => {
  logger.error(err, {
    method: req.method,
    path: req.originalUrl,
    stack: err.stack,
    correlationId: req.correlationId,
  });

  const statusCode = err.statusCode || 500;
  const message = err.isOperational ? err.message : 'Internal Server Error';

  res.status(statusCode).json({
    statusCode: statusCode,
    status: 'error',
    message,
  });
};