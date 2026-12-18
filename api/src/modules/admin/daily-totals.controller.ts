import { NextFunction, Response } from 'express';
import { z } from 'zod';
import { AuthRequest } from '../../lib/auth/auth.middleware';
import { AppError } from '../../lib/error/error';
import { DailyTotalsService } from './daily-totals.service';

const DailyTotalsQueryDTO = z
  .object({
    date: z.string().optional(),
  })
  .strict();

export class DailyTotalsController {
  constructor(private readonly service: DailyTotalsService) {}

  // GET /admin/daily-totals?date=YYYY-MM-DD (admin only, FR-28)
  getDailyTotals = async (
    req: AuthRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      if (!req.user) {
        throw new AppError('Authentication token is required', 401);
      }
      const parsed = DailyTotalsQueryDTO.safeParse(req.query);
      if (!parsed.success) {
        throw new AppError(
          parsed.error.issues[0]?.message ?? 'Invalid request',
          422,
        );
      }
      res
        .status(200)
        .json(await this.service.getDailyTotals(parsed.data.date));
    } catch (err) {
      next(err);
    }
  };
}
