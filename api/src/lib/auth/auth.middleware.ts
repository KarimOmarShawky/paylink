import { NextFunction, Response } from 'express';
import { AppRequest } from '../correlation/correlationID';
import { AppError } from '../error/error';
import { verifyAccessToken } from './jwt';

export type AuthenticatedUser = {
  id: string;
  role: string;
};

// Request after requireAuth runs: req.user is the logged-in user.
export type AuthRequest = AppRequest & {
  user?: AuthenticatedUser;
};

// Reject requests without a valid "Authorization: Bearer <token>" header.
export const requireAuth = (
  req: AuthRequest,
  _res: Response,
  next: NextFunction,
): void => {
  const header = req.headers.authorization;

  if (!header || !header.startsWith('Bearer ')) {
    next(new AppError('Authentication token is required', 401));
    return;
  }

  try {
    const payload = verifyAccessToken(header.slice('Bearer '.length));
    req.user = { id: payload.sub, role: payload.role };
    next();
  } catch {
    next(new AppError('Invalid or expired token', 401));
  }
};

// Use after requireAuth: only the listed roles may continue.
// Example: requireRole('support', 'admin')
export const requireRole = (...roles: string[]) => {
  return (req: AuthRequest, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(new AppError('Authentication token is required', 401));
      return;
    }

    if (!roles.includes(req.user.role)) {
      next(new AppError('You do not have permission for this action', 403));
      return;
    }

    next();
  };
};
