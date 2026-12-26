/**
 * BE-71 (EQ-03): SMS yetkazish holati. Eskiz `callback_url` ga yuboradi → gateway
 * (`POST /webhooks/sms/eskiz/<sir>`) → `notification_queue_v2` → notification-service jurnali
 * (`notification.sms_message`). Telefon raqami navbatga tushmaydi — xabar provayder ID si bo‘yicha topiladi.
 */
export const SMS_DELIVERY_STATUS_EVENT = 'sms.delivery-status';

export interface SmsDeliveryStatusEvent {
  /** Hozir faqat `eskiz`. */
  provider: string;
  /** Provayder yuborishda bergan ID (Eskiz: `id` → callback’da `request_id`). */
  messageId: string;
  /** Provayder holati, o‘zgartirilmagan: `DELIVRD`, `UNDELIV`, `EXPIRED`, … */
  status: string;
  /** Callback gateway’ga kelgan vaqt (ISO). */
  receivedAt: string;
}
