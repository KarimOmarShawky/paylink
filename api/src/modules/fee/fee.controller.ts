import { NextFunction, Response } from 'express';
import { ZodType } from 'zod';
import { AuthRequest } from '../../lib/auth/auth.middleware';
import { AppError } from '../../lib/error/error';
import {
  CalculateFeeDTO,
  CreatePromotionDTO,
  FeeRuleParamsDTO,
  UpdateFeeRuleDTO,
} from './fee.dto';
import { FeeService } from './fee.service';

function parse<T>(schema: ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);

  if (!result.success) {
    const message = result.error.issues[0]?.message ?? 'Invalid request';
    throw new AppError(message, 422);
  }

  return result.data;
}

export class FeeController {
  constructor(private readonly feeService: FeeService) {}

  // POST /fees/calculate
  // POST /fees/calculate
  calculateFee = async (
    req: AuthRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const parsed = parse(CalculateFeeDTO, req.body);
      const { at: _ignoredAt, ...safeBody } = parsed;
      const result = await this.feeService.calculateFee({
        ...safeBody,
        at: new Date().toISOString(),
      });

      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };

  // GET /fees/rules
  listRules = async (
    req: AuthRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const rules = await this.feeService.listRules();
      const isAdmin = req.user?.role === 'admin';
      const sanitizedRules = isAdmin
        ? rules : rules.map(({ commissionRate: _omitted, ...publicRule }) => publicRule);
      res.status(200).json(sanitizedRules);
    } catch (err) {
      next(err);
    }
  };

  // PATCH /fees/rules/:id
  updateRule = async (
    req: AuthRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const params = parse(FeeRuleParamsDTO, req.params);
      const data = parse(UpdateFeeRuleDTO, req.body);
      if (!req.user) throw new AppError('Authentication token is required', 401);
      const updated = await this.feeService.updateRule(req.user, params.id, data, req.user.id);

      res.status(200).json(updated);
    } catch (err) {
      next(err);
    }
  };

  // GET /fees/promotions
  listPromotions = async (
    _req: AuthRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const promotions = await this.feeService.listPromotions();
      res.status(200).json(promotions);
    } catch (err) {
      next(err);
    }
  };

  // POST /fees/promotions
  createPromotion = async (
    req: AuthRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const data = parse(CreatePromotionDTO, req.body);
      if (!req.user) throw new AppError('Authentication token is required', 401);
      const promotion = await this.feeService.createPromotion(req.user, data, req.user.id);
      res.status(201).json(promotion);
    } catch (err) {
      next(err);
    }
  };
}
