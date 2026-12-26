import { NotificationChannel } from '../entities/notification-delivery.entity';

export interface AdapterMessage {
  recipient: string;
  title: string;
  body: string;
}

/** BE-71: provayder xabarga bergan ID — yetkazish holati shu bo‘yicha keladi. */
export interface DeliveryReceipt {
  provider: string;
  messageId: string;
}

export interface NotificationAdapter {
  readonly channel: NotificationChannel;
  isConfigured(): boolean;
  /** ID bermaydigan kanal (webhook, email, Telegram) hech narsa qaytarmaydi. */
  send(message: AdapterMessage): Promise<DeliveryReceipt | void>;
}

export const NOTIFICATION_ADAPTERS = Symbol('NOTIFICATION_ADAPTERS');
