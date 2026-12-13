import { NextFunction, Response } from 'express';
import { ZodType } from 'zod';
import { AuthRequest } from '../../lib/auth/auth.middleware';
import { AppError } from '../../lib/error/error';
import {
  CreatePaymentDTO,
  PaymentParamsDTO,
  ResolvePaymentDTO,
} from './payments.dto';
import { PaymentsService } from './payments.service';

function parse<T>(schema: ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);

  if (!result.success) {
    const message = result.error.issues[0]?.message ?? 'Invalid request';
    throw new AppError(message, 422);
  }

  return result.data;
}

export class PaymentsController {
  constructor(private readonly paymentsService: PaymentsService) {}

  // POST /payments
  // The Idempotency-Key header is required (FR-10): retrying with the
  // same key returns the original payment instead of paying twice.
  createPayment = async (
    req: AuthRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      if (!req.user) {
        throw new AppError('Authentication token is required', 401);
      }

      const idempotencyKey = req.headers['idempotency-key'];
      if (typeof idempotencyKey !== 'string' || !idempotencyKey.trim()) {
        throw new AppError('Idempotency-Key header is required', 400);
      }

      const data = parse(CreatePaymentDTO, req.body);
      const result = await this.paymentsService.createPayment(
        req.user,
        idempotencyKey.trim(),
        data,
      );

      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  };

  // POST /payments/:reference/resolve (support/admin only, enforced
  // by requireRole in the routes and again in the service)
  resolvePayment = async (
    req: AuthRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      if (!req.user) {
        throw new AppError('Authentication token is required', 401);
      }
      const params = parse(PaymentParamsDTO, req.params);
      const data = parse(ResolvePaymentDTO, req.body);
      const result = await this.paymentsService.resolveUnknown(
        req.user,
        params.reference,
        data.outcome,
      );
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };

  // GET /payments/:reference
  getPayment = async (
    req: AuthRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      if (!req.user) {
        throw new AppError('Authentication token is required', 401);
      }

      const params = parse(PaymentParamsDTO, req.params);
      const result = await this.paymentsService.getPayment(
        req.user,
        params.reference,
      );

      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };
}
