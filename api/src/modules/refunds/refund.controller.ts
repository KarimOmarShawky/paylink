import { NextFunction, Response } from 'express';
import { ZodType } from 'zod';
import { AuthRequest } from '../../lib/auth/auth.middleware';
import { AppError } from '../../lib/error/error';
import { CreateRefundDTO, ListRefundsDTO, RefundParamsDTO, RefundRequestDTO, ReviewRefundDTO } from './refund.dto';
import { RefundRequest } from './refund.model';
import { RefundService } from './refund.service';

function parse<T>(schema: ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new AppError(result.error.issues[0]?.message ?? 'Invalid request', 422);
  }
  return result.data;
}

function toRefundRequestDTO(request: RefundRequest): RefundRequestDTO {
  return {
    id: request.id,
    paymentId: request.payment_id,
    userId: request.user_id,
    amount: request.amount,
    status: request.status,
    reason: request.reason,
    rejectionReason: request.rejection_reason,
    reviewedBy: request.reviewed_by,
    createdAt: request.created_at,
    reviewedAt: request.reviewed_at,
  };
}

export class RefundController {
  constructor(private readonly refundService: RefundService) {}

  createRequest = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user) throw new AppError('Authentication token is required', 401);
      const body = parse(CreateRefundDTO, req.body);
      const result = await this.refundService.createRequest(req.user, body.paymentId, body.reason ?? null);
      res.status(201).json(toRefundRequestDTO(result));
    } catch (error) {
      next(error);
    }
  };

  listRequests = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
    try {
      if (!req.user) throw new AppError('Authentication token is required', 401);
      const query = parse(ListRefundsDTO, req.query);
      const result = await this.refundService.listRequests(req.user, query);
      res.status(200).json(result.map(toRefundRequestDTO));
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
      res.status(200).json(toRefundRequestDTO(result));
    } catch (error) {
      next(error);
    }
  };
}
