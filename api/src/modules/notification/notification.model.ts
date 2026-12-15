export enum NotificationChannel {
  Sms = 'sms',
  Push = 'push',
  Email = 'email',
}

export enum NotificationStatus {
  Pending = 'pending',
  Sent = 'sent',
  Failed = 'failed',
  Undelivered = 'undelivered',
}

export enum NotificationEventType {
  PaymentCompleted = 'payment_completed',
  PaymentFailed = 'payment_failed',
  PaymentRejected = 'payment_rejected',
  Generic = 'generic',
}

export enum PaymentNotificationStatus {
  Completed = 'completed',
  Failed = 'failed',
  Rejected = 'rejected',
}

export interface Notification {
  id: string;
  user_id: string;
  payment_id: string | null;
  payment_reference: string | null;
  event_type: NotificationEventType;
  channel: NotificationChannel;
  recipient: string;
  subject: string | null;
  message: string;
  failure_reason: string | null;
  status: NotificationStatus;
  retry_count: number;
  max_retries: number;
  last_error: string | null;
  metadata: Record<string, unknown>;
  sent_at: Date | null;
  next_retry_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface NotificationConfig {
  maxRetries: number;
  retryDelayMs: number;
}