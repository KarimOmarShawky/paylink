import { NextFunction, Response } from 'express';
import { ZodType } from 'zod';
import { AuthRequest } from '../../lib/auth/auth.middleware';
import { AppError } from '../../lib/error/error';
import { WalletParamsDTO } from '../wallet/wallet.dto';
import { HistoryQueryDTO } from './ledger.dto';
import { LedgerService } from './ledger.service';

function parse<T>(schema: ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);

  if (!result.success) {
    const message = result.error.issues[0]?.message ?? 'Invalid request';
    throw new AppError(message, 422);
  }

  return result.data;
}

export class LedgerController {
  constructor(private readonly ledgerService: LedgerService) {}

  // GET /wallets/:userId/balance
  getBalance = async (
    req: AuthRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      if (!req.user) {
        throw new AppError('Authentication token is required', 401);
      }

      const params = parse(WalletParamsDTO, req.params);
      const result = await this.ledgerService.getBalance(
        req.user,
        params.userId,
      );

      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };

  // GET /wallets/:userId/history
  getHistory = async (
    req: AuthRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      if (!req.user) {
        throw new AppError('Authentication token is required', 401);
      }

      const params = parse(WalletParamsDTO, req.params);
      const query = parse(HistoryQueryDTO, req.query);
      const result = await this.ledgerService.getHistory(
        req.user,
        params.userId,
        query,
      );

      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };
}
