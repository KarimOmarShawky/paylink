import { NextFunction, Request, Response } from 'express';
import { AuthRequest } from '../../lib/auth/auth.middleware';
import { ZodType } from 'zod';
import { AppError } from '../../lib/error/error';
import {
  BlockUserDTO,
  LoginDTO,
  RegisterUserDTO,
} from './user.dto';
import { UserService } from './user.service';

// Validate a request body against a DTO schema.
// Throws a 422 AppError with the first validation message when invalid.
function parseBody<T>(schema: ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);

  if (!result.success) {
    const message =
      result.error.issues[0]?.message ?? 'Invalid request body';
    throw new AppError(message, 422);
  }

  return result.data;
}

export class UserController {
  constructor(private readonly userService: UserService) {}

  // POST /users/register
  register = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const data = parseBody(RegisterUserDTO, req.body);
      const user = await this.userService.register(data);
      res.status(201).json(user);
    } catch (err) {
      next(err);
    }
  };

  // POST /users/login
  login = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const data = parseBody(LoginDTO, req.body);
      const result = await this.userService.login(data);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };

  // GET /users/:id
  getUser = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const user = await this.userService.getUserById(String(req.params.id));
      res.status(200).json(user);
    } catch (err) {
      next(err);
    }
  };

  // POST /users/:id/upgrade
  upgradeVerification = async (
    req: AuthRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      if (!req.user) throw new AppError('Authentication token is required', 401);
      const user = await this.userService.upgradeVerification(req.user, String(req.params.id));
      res.status(200).json(user);
    } catch (err) {
      next(err);
    }
  };

  // POST /users/:id/block
  blockUser = async (
    req: AuthRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      if (!req.user) throw new AppError('Authentication token is required', 401);
      const data = parseBody(BlockUserDTO, req.body);
      const user = await this.userService.blockUser(req.user, String(req.params.id), data);
      res.status(200).json(user);
    } catch (err) {
      next(err);
    }
  };

  // POST /users/:id/unblock
  unblockUser = async (
    req: AuthRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      if (!req.user) throw new AppError('Authentication token is required', 401);
      const user = await this.userService.unblockUser(req.user, String(req.params.id));
      res.status(200).json(user);
    } catch (err) {
      next(err);
    }
  };
}
