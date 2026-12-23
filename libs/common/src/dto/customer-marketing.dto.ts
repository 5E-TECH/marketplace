/**
 * BE-109: mijozga reklama SMS i — lead-service kampaniyasi → notification-service. Telefon faqat so‘rov ichida; kalit
 * (`key`) bo‘yicha SMS bir marta yaratiladi, takror so‘rov o‘sha SMS holatini qaytaradi.
 */
export const CUSTOMER_MARKETING_RPC = {
  /** CustomerMarketingSmsInput → CustomerMarketingSmsStatus | null (null — qabul qilinmadi, SMS yaratilmadi). */
  SEND: 'notification.customer-marketing.send',
  /** { keys } → CustomerMarketingSmsStatus[] — yaratilmagan kalit ro‘yxatda yo‘q. */
  STATUSES: 'notification.customer-marketing.statuses',
} as const;

/** Bitta `STATUSES` so‘rovidagi kalitlar chegarasi. */
export const CUSTOMER_MARKETING_STATUS_MAX = 1_000;

export interface CustomerMarketingSmsInput {
  key: string;
  phone: string;
  text: string;
  /** ISO vaqt: shundan keyin SMS yaratilmaydi (navbatda qolib ketgan eski so‘rov kech yubormasin). */
  sendBefore: string;
}

/**
 * PENDING — hali yakuniy emas (09:00 ni kutmoqda, qayta urinish yoki yuborilmoqda); SKIPPED — mijozga ketmagani aniq
 * (rozilik bekor qilingan, SMS o‘chiq, provayder rad etdi); FAILED — natijasi noma’lum, ketgan bo‘lishi mumkin.
 */
export type CustomerMarketingSmsState =
  'PENDING' | 'SENT' | 'SKIPPED' | 'FAILED';

export interface CustomerMarketingSmsStatus {
  key: string;
  status: CustomerMarketingSmsState;
  /** ISO vaqt — faqat SENT da. */
  sentAt: string | null;
}
