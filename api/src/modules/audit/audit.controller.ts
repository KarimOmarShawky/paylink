import { NextFunction, Response } from 'express';
import { z } from 'zod';
import { AuthRequest } from '../../lib/auth/auth.middleware';
import { AppError } from '../../lib/error/error';
import { AuditService } from './audit.service';

const ListAuditQueryDTO = z.object({
  entityReference: z.string().trim().min(1).max(200).optional(),
  action: z.string().trim().min(1).max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export class AuditController {
  constructor(private readonly auditService: AuditService) {}

  // GET /audit-logs (support/admin only, enforced in the routes)
  list = async (
    req: AuthRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      if (!req.user) {
        throw new AppError('Authentication token is required', 401);
      }
      const parsed = ListAuditQueryDTO.safeParse(req.query);
      if (!parsed.success) {
        throw new AppError(
          parsed.error.issues[0]?.message ?? 'Invalid query',
          422,
        );
      }
      res.status(200).json(await this.auditService.list(parsed.data));
    } catch (err) {
      next(err);
    }
  };
}
