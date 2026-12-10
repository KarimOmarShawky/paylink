import { NextFunction, Response } from 'express';
import { ZodType } from 'zod';
import { AuthRequest } from '../../lib/auth/auth.middleware';
import { AppError } from '../../lib/error/error';
import { TopUpDTO, WalletParamsDTO } from './wallet.dto';
import { WalletService } from './wallet.service';

function parse<T>(schema: ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);

  if (!result.success) {
    const message = result.error.issues[0]?.message ?? 'Invalid request';
    throw new AppError(message, 422);
  }

  return result.data;
}

export class WalletController {
  constructor(private readonly walletService: WalletService) {}

  // POST /wallets/:userId/topup
  topUp = async (
    req: AuthRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      if (!req.user) {
        throw new AppError('Authentication token is required', 401);
      }

      const params = parse(WalletParamsDTO, req.params);
      const data = parse(TopUpDTO, req.body);
      const result = await this.walletService.topUp(
        req.user,
        params.userId,
        data,
      );

      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };
}
