import { Router } from 'express';
import { userRoutes } from './modules/user/routes';
import { billerRoutes } from './modules/biller/biller.routes';

export const router = Router();

router.use('/users', userRoutes);
router.use('/billers', billerRoutes);