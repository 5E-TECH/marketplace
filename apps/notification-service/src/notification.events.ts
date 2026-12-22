import { NotificationChannel } from './entities/notification-delivery.entity';

export interface NotificationRecipient {
  /** null — tizim foydalanuvchisi emas (mijozga SMS, BE-24). */
  userId: string | null;
  email?: string | null;
  phone?: string | null;
  telegramChatId?: string | null;
  channels?: NotificationChannel[];
}

export interface ProductHiddenEvent {
  sellerUserId: string;
  productId: string;
  productName: string;
  shopId: string;
  reason: string;
}

export interface OrderCreatedEvent {
  orderId: string;
  orderNumber?: string;
  recipients: NotificationRecipient[];
  totalAmount?: number;
}

export interface OrderAdminActionEvent {
  orderId: string;
  reason: string;
  recipients: NotificationRecipient[];
}

/** C4.2 — qaytarish so'rovi holati o'zgardi (checkout emit qiladi). */
export interface ReturnStatusChangedEvent {
  returnId: string;
  orderId: string;
  status: 'SUBMITTED' | 'IN_REVIEW' | 'APPROVED' | 'REJECTED' | 'REFUNDED';
  comment?: string | null;
  amount?: number;
  recipients: NotificationRecipient[];
}
