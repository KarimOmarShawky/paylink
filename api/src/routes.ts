import { Router } from 'express';
import { userRoutes } from './modules/user/routes';
import { walletRoutes } from './modules/wallet/wallet.routes';

export const router = Router();

router.use('/users', userRoutes);
router.use('/wallets', walletRoutes);
