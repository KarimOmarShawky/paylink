import express from 'express';
import path from 'path';
import { generateCorrelationId } from './lib/correlation/correlationID';
import { AppError } from './lib/error/error';
import { globalErrorHandler } from './lib/error/error.handler';
import { router } from './routes';

export function createApp() {
  const app = express();

  // Correlation ID first, so every later log line can carry it.
  app.use(generateCorrelationId);
  app.use(express.json());

  app.get('/', (_req, res) => {
    res.send('PayLink API');
  });

  app.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  // Same-origin demo frontend for manual testing and the demo video.
  // It uses the API routes below, so no CORS setup is needed.
  app.use('/demo', express.static(path.resolve(process.cwd(), 'demo')));

  app.use(router);

  // Unknown routes get the same error shape as everything else.
  app.use((_req, _res, next) => {
    next(new AppError('Route not found', 404));
  });

  // Global error handler must be registered last.
  app.use(globalErrorHandler);

  return app;
}
