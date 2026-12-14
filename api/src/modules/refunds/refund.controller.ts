import { NextFunction, Response } from 'express';
import { ZodType } from 'zod';
import { AuthRequest } from '../../lib/auth/auth.middleware';
import { AppError } from '../../lib/error/error';
import { CreateRefundDTO, RefundParamsDTO, ReviewRefundDTO } from './refund.dto';
import { RefundService } from './refund.service';

function parse<T>(schema: ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new AppError(result.error.issues[0]?.message ?? 'Invalid request', 422);
  }
  return result.data;
}

export class RefundController {
  constructor(private readonly refundService: RefundService) {}

  createRequest = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user) throw new AppError('Authentication token is required', 401);
      const body = parse(CreateRefundDTO, req.body);
      const result = await this.refundService.createRequest(req.user, body.paymentId);
      res.status(201).json(result);
    } catch (error) {
      next(error);
    }
  };

  listRequests = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user) throw new AppError('Authentication token is required', 401);
      const result = await this.refundService.listRequests(req.user);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  };

  reviewRequest = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user) throw new AppError('Authentication token is required', 401);
      const params = parse(RefundParamsDTO, req.params);
      const body = parse(ReviewRefundDTO, req.body);
      const result = await this.refundService.reviewRequest(req.user, params.id, body);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  };
}
