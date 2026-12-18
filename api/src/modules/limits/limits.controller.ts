import { NextFunction, Response } from 'express';
import { ZodType } from 'zod';
import { AuthRequest } from '../../lib/auth/auth.middleware';
import { AppError } from '../../lib/error/error';
import { UpdateLimitsDTO } from './limits.dto';
import { LimitsService } from './limits.service';

function parse<T>(schema: ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);

  if (!result.success) {
    const message = result.error.issues[0]?.message ?? 'Invalid request';
    throw new AppError(message, 422);
  }

  return result.data;
}

export class LimitsController {
  constructor(private readonly limitsService: LimitsService) {}

  // GET /limits
  getLimits = async (
    _req: AuthRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const limits = await this.limitsService.getLimits();
      res.status(200).json(limits);
    } catch (err) {
      next(err);
    }
  };

  // PATCH /limits (admin only, FR-24)
  updateLimits = async (
    req: AuthRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      if (!req.user) {
        throw new AppError('Authentication token is required', 401);
      }
      const data = parse(UpdateLimitsDTO, req.body);
      const updated = await this.limitsService.updateLimits(req.user, data);
      res.status(200).json(updated);
    } catch (err) {
      next(err);
    }
  };
}
