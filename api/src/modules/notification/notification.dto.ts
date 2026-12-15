import { z } from 'zod';
import {
  NotificationChannel,
  NotificationEventType,
  NotificationStatus,
  PaymentNotificationStatus,
} from './notification.model';

const MONEY_REGEX = /^(0|[1-9]\d{0,16})(\.\d{1,2})?$/;

export const NotificationParamsDTO = z.object({id: z.string().uuid('Invalid notification ID'),});
export type NotificationParamsDTOType = z.infer<typeof NotificationParamsDTO>;
export const UserNotificationParamsDTO = z.object({userId: z.string().uuid('Invalid user ID'),});
export type UserNotificationParamsDTOType = z.infer<typeof UserNotificationParamsDTO>;

export const ListNotificationsQueryDTO = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
  channel: z.enum(NotificationChannel).optional(),
  status: z.enum(NotificationStatus).optional(),
});

export type ListNotificationsQueryDTOType = z.infer<typeof ListNotificationsQueryDTO>;

export const UndeliveredQueryDTO = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

export type UndeliveredQueryDTOType = z.infer<typeof UndeliveredQueryDTO>;

export const SendNotificationDTO = z.object({
  userId: z.string().uuid('Invalid user ID'),
  channel: z.enum(NotificationChannel),
  recipient: z.string().trim().min(1, 'Recipient cannot be empty').optional(),
  subject: z.string().trim().min(1, 'Subject cannot be empty').optional(),
  message: z.string().trim().min(1, 'Message is required'),
  eventType: z.enum(NotificationEventType).optional()
    .default(NotificationEventType.Generic),
  paymentId: z.string().uuid('Invalid payment ID').optional(),
  paymentReference: z.string().trim()
    .min(1, 'Payment reference cannot be empty')
    .optional(),
  failureReason: z.string().trim()
    .min(1, 'Failure reason cannot be empty')
    .optional(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

export type SendNotificationDTOType = z.infer<typeof SendNotificationDTO>;

export const NotifyPaymentResultDTO = z
  .object({
    userId: z.string().uuid('Invalid user ID'),
    paymentId: z.string().uuid('Invalid payment ID').optional(),
    paymentReference: z.string().trim()
      .min(1, 'Payment reference cannot be empty')
      .optional(),
    status: z.enum(PaymentNotificationStatus),
    amount: z.string().trim()
      .regex(MONEY_REGEX, 'Amount must be a valid decimal')
      .optional(),
    billerName: z.string().trim().min(1, 'Biller name cannot be empty').optional(),
    failureReason: z.string().trim()
      .min(1, 'Failure reason cannot be empty')
      .optional(),
    phoneNumber: z.string().trim().min(1, 'Phone number cannot be empty').optional(),
    pushToken: z.string().trim().min(1, 'Push token cannot be empty').optional(),
    email: z.string().trim().min(1, 'Email cannot be empty').optional(),
  })
  .superRefine((data, ctx) => {
    if (
      (data.status === PaymentNotificationStatus.Failed ||
        data.status === PaymentNotificationStatus.Rejected) && !data.failureReason ) 
    {
      ctx.addIssue({
        code: 'custom',
        path: ['failureReason'],
        message: 'Failure reason is required when payment fails or is rejected',
      });
    }
  });

export type NotifyPaymentResultDTOType = z.infer<typeof NotifyPaymentResultDTO>;

export type NotificationDTO = {
  id: string;
  userId: string;
  paymentId: string | null;
  paymentReference: string | null;
  eventType: NotificationEventType;
  channel: NotificationChannel;
  recipient: string;
  subject: string | null;
  message: string;
  failureReason: string | null;
  status: NotificationStatus;
  retryCount: number;
  maxRetries: number;
  lastError: string | null;
  metadata: Record<string, unknown>;
  sentAt: Date | null;
  nextRetryAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

export type PaymentNotificationResultDTO = {
  paymentId: string | null;
  paymentReference: string | null;
  eventType: NotificationEventType;
  sms: NotificationDTO | null;
  push: NotificationDTO | null;
  email: NotificationDTO | null;
  warnings: string[];
};