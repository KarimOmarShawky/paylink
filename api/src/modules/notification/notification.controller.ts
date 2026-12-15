import { NextFunction, Response } from 'express';
import { ZodType } from 'zod';
import { AuthRequest } from '../../lib/auth/auth.middleware';
import { AppError } from '../../lib/error/error';
import {
  ListNotificationsQueryDTO,
  NotificationParamsDTO,
  NotifyPaymentResultDTO,
  SendNotificationDTO,
  UndeliveredQueryDTO,
  UserNotificationParamsDTO,
} from './notification.dto';
import { NotificationService } from './notification.service';

function parse<T>(schema: ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);

  if (!result.success) {
    const message = result.error.issues[0]?.message ?? 'Invalid request';
    throw new AppError(message, 422);
  }

  return result.data;
}

export class NotificationController {
  constructor(private readonly notificationService: NotificationService) {}

  // POST /notifications/send
  sendNotification = async (
    req: AuthRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const data = parse(SendNotificationDTO, req.body);
      const notification = await this.notificationService.sendNotification(data);
      res.status(201).json(notification);
    } catch (err) {
      next(err);
    }
  };

  // POST /notifications/payment
  notifyPaymentResult = async (
    req: AuthRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const data = parse(NotifyPaymentResultDTO, req.body);
      const result = await this.notificationService.notifyPaymentResult(data);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };

  // POST /notifications/:id/retry
  retryNotification = async (
    req: AuthRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const params = parse(NotificationParamsDTO, req.params);
      const result = await this.notificationService.retryNotification( params.id,);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };

  // GET /notifications/user/:userId
  listUserNotifications = async (
    req: AuthRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      if (!req.user) {
        throw new AppError('Authentication token is required', 401);
      }

      const params = parse(UserNotificationParamsDTO, req.params);
      const query = parse(ListNotificationsQueryDTO, req.query);
      const notifications = await this.notificationService.listUserNotifications(req.user,params.userId,query,);
      res.status(200).json(notifications);
    } catch (err) {
      next(err);
    }
  };

  // GET /notifications/undelivered
  listUndelivered = async (
    req: AuthRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const query = parse(UndeliveredQueryDTO, req.query);
      const notifications = await this.notificationService.listUndelivered(query);
      res.status(200).json(notifications);
    } catch (err) {
      next(err);
    }
  };

  // GET /notifications/:id
  getNotificationById = async (
    req: AuthRequest,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      if (!req.user) {
        throw new AppError('Authentication token is required', 401);
      }

      const params = parse(NotificationParamsDTO, req.params);
      const notification = await this.notificationService.getNotificationById(req.user,params.id,);
      res.status(200).json(notification);
    } catch (err) {
      next(err);
    }
  };
}