import { Router } from 'express';
import { userRoutes } from './modules/user/routes';

export const router = Router();

router.use('/users', userRoutes);
