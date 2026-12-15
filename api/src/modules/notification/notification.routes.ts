import { Router } from 'express';
import {
  requireAuth,
  requireRole,
} from '../../lib/auth/auth.middleware';
import { Database } from '../../lib/db';
import { UserRepository } from '../user/user.repository';
import { NotificationController } from './notification.controller';
import {
  createPaymentNotificationSubscriber,
  paymentEvents,
} from './notification.payment-events';
import { NotificationRepository } from './notification.repo';
import { NotificationService } from './notification.service';

// Wire the notification module: repositories -> service -> controller.
const database = Database.getInstance();
const notificationRepository = new NotificationRepository(database.getPool());
const userRepository = new UserRepository(database.getPool());
export const notificationService = new NotificationService(
  notificationRepository,
  userRepository,
);

// Observer wiring (FR-22): subscribe to payment-settled events. This module
// is imported by routes.ts, so the subscription is active at app startup;
// the payments module only has to publish (see notification.payment-events.ts
// for the exact one-line hook, kept out of this branch to avoid conflicts
// with the PRs that own the payments module).
paymentEvents.subscribe(
  createPaymentNotificationSubscriber(notificationService),
);
const notificationController = new NotificationController(notificationService);
export const notificationRoutes = Router();

notificationRoutes.post('/send', requireAuth,
  requireRole('support', 'admin'), notificationController.sendNotification,
);

notificationRoutes.post('/payment', requireAuth,
  requireRole('support', 'admin'), notificationController.notifyPaymentResult,
);

notificationRoutes.post('/:id/retry', requireAuth,
  requireRole('support', 'admin'), notificationController.retryNotification,
);

notificationRoutes.get('/undelivered',requireAuth,
  requireRole('support', 'admin'), notificationController.listUndelivered,
);

notificationRoutes.get('/user/:userId', requireAuth, notificationController.listUserNotifications,);
notificationRoutes.get('/:id', requireAuth, notificationController.getNotificationById,);