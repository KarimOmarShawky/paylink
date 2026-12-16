import { Router } from 'express';
import {
  requireAuth,
  requireRole,
} from '../../lib/auth/auth.middleware';
import { Database } from '../../lib/db';
import { idempotencyMiddleware } from '../../lib/idempotency/idempotency';
import { AuditRepository } from '../audit/audit.repo';
import { AuditService } from '../audit/audit.service';
import { WalletRepository } from '../wallet/wallet.repo';
import { UserController } from './user.controller';
import { UserRepository } from './user.repository';
import { UserService } from './user.service';

// Wire the user module: repositories -> service -> controller.
const database = Database.getInstance();
const userRepository = new UserRepository(database.getPool());
const walletRepository = new WalletRepository(database.getPool());
const userService = new UserService(
  userRepository,
  walletRepository,
  database,
  new AuditService(new AuditRepository(database.getPool())),
);
const userController = new UserController(userService);

export const userRoutes = Router();

// Public routes.
// Register is idempotent when the client sends an Idempotency-Key,
// so a retried registration does not create a duplicate account.
userRoutes.post(
  '/register',
  idempotencyMiddleware(),
  userController.register,
);
userRoutes.post('/login', userController.login);

// admins users only.
userRoutes.get(
  '/:id',
  requireAuth,
  requireRole('support', 'admin'),
  userController.getUser,
);

// Staff only: upgrading, blocking and unblocking are support/admin actions.
userRoutes.post(
  '/:id/upgrade',
  requireAuth,
  requireRole('support', 'admin'),
  userController.upgradeVerification,
);
userRoutes.post(
  '/:id/block',
  requireAuth,
  requireRole('support', 'admin'),
  userController.blockUser,
);
userRoutes.post(
  '/:id/unblock',
  requireAuth,
  requireRole('support', 'admin'),
  userController.unblockUser,
);
