import { NextFunction, Response } from 'express';
import { z, ZodType } from 'zod';
import { AuthRequest } from '../../lib/auth/auth.middleware';
import { AppError } from '../../lib/error/error';
import {
  CreateReconciliationReportDTO,
  ReconciliationReportParamsDTO,
} from './reconciliation.dto';
import { ReconciliationService } from './reconciliation.service';

function parse<T>(schema: ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new AppError(
      result.error.issues[0]?.message ?? 'Invalid request',
      422,
    );
  }
  return result.data;
}

const ListReportsQueryDTO = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export class ReconciliationController {
  constructor(
    private readonly reconciliationService: ReconciliationService,
  ) {}

  // POST /reconciliation/settlement-files (support/admin only)
  // Async intake: records the file, publishes SettlementFileReceived
  // to Redis Streams, and the consumer creates the report. The
  // Idempotency-Key must be a UUID and becomes the event ID.
  receiveSettlementFile = async (
    req: AuthRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      if (!req.user) {
        throw new AppError('Authentication token is required', 401);
      }
      const eventId = parse(
        z.string().uuid('Idempotency-Key must be a UUID'),
        req.header('Idempotency-Key'),
      );
      const data = parse(CreateReconciliationReportDTO, req.body);
      const result = await this.reconciliationService.receiveSettlementFile(
        req.user,
        data,
        eventId,
      );
      res.status(202).json(result);
    } catch (err) {
      next(err);
    }
  };

  // POST /reconciliation/reports (support/admin only)
  // Synchronous manual run; required UUID Idempotency-Key prevents
  // duplicate reports for the same settlement file.
  createReport = async (
    req: AuthRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      if (!req.user) {
        throw new AppError('Authentication token is required', 401);
      }
      const eventId = parse(
        z.string().uuid('Idempotency-Key must be a UUID'),
        req.header('Idempotency-Key'),
      );
      const data = parse(CreateReconciliationReportDTO, req.body);
      const result =
        await this.reconciliationService.createReportDirect(
          req.user,
          data,
          eventId,
        );
      res.status(result.duplicate ? 200 : 201).json(result.report);
    } catch (err) {
      next(err);
    }
  };

  // GET /reconciliation/reports (support/admin only)
  listReports = async (
    req: AuthRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      if (!req.user) {
        throw new AppError('Authentication token is required', 401);
      }
      const query = parse(ListReportsQueryDTO, req.query);
      res
        .status(200)
        .json(
          await this.reconciliationService.listReports(
            req.user,
            query.limit,
          ),
        );
    } catch (err) {
      next(err);
    }
  };

  // GET /reconciliation/reports/:id (support/admin only)
  getReport = async (
    req: AuthRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      if (!req.user) {
        throw new AppError('Authentication token is required', 401);
      }
      const params = parse(ReconciliationReportParamsDTO, req.params);
      res
        .status(200)
        .json(
          await this.reconciliationService.getReport(req.user, params.id),
        );
    } catch (err) {
      next(err);
    }
  };
}
