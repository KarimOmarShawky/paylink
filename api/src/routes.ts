import { Router } from 'express';
import { billerRoutes } from './modules/biller/biller.routes';
import { userRoutes } from './modules/user/routes';
import { walletRoutes } from './modules/wallet/wallet.routes';

export const router = Router();

router.use('/users', userRoutes);
router.use('/wallets', walletRoutes);
router.use('/billers', billerRoutes);
