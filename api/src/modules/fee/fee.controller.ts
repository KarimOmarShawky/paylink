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
  calculateFee = async (
    req: AuthRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const data = parse(CalculateFeeDTO, req.body);
      const result = await this.feeService.calculateFee(data);

      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };

  // GET /fees/rules
  listRules = async (
    _req: AuthRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const rules = await this.feeService.listRules();
      res.status(200).json(rules);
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
      const updated = await this.feeService.updateRule(params.id, data);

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
      const promotion = await this.feeService.createPromotion(data);

      res.status(201).json(promotion);
    } catch (err) {
      next(err);
    }
  };
}
