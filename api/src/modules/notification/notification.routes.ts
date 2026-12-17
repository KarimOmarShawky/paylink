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

// Observer wiring (FR-22): subscribe to payment-settled events on the shared
// EventBus (Redis Streams in runtime, in-memory in tests). PaymentsService
// publishes after transactions commit so notification failures never affect money.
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