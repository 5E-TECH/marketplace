import {
  CUSTOMER_MARKETING_NOTIFICATION_TYPE,
  SMS_QUIET_HOURS,
  SmsQuietHours,
} from '@app/common';

// Oyna hisobi — `@app/common` (BE-109: lead-service kampaniyani ham shu oynada yuboradi)
export { SMS_QUIET_HOURS, smsQuietUntil } from '@app/common';
export type { SmsQuietHours } from '@app/common';

/** BE-136: «Tovar yana sotuvda» SMS i (`notification.type`). */
export const BACK_IN_STOCK_NOTIFICATION_TYPE = 'back_in_stock';

/** BE-49 (13-qoida): javob bermagan mijozga SMS faqat 09:00–21:00 da — 3-qoidaning qo‘ng‘iroq oynasi [taklif]. */
export const NO_ANSWER_SMS_QUIET_HOURS: SmsQuietHours = { from: 21, to: 9 };

/**
 * Tinch oyna qo‘llanadigan xabar turlari va har birining oynasi. Tranzaksion SMS (kirish kodi, buyurtma holati, to‘lov)
 * kechasi ham ketadi — ular bu ro‘yxatda yo‘q.
 */
export const SMS_QUIET_WINDOWS: ReadonlyMap<string, SmsQuietHours> = new Map([
  ['broadcast', SMS_QUIET_HOURS],
  ['lead_no_answer', NO_ANSWER_SMS_QUIET_HOURS],
  // BE-108 (SAYT-4, 8-bo‘lim): mijozga reklama SMS i — 09:00–18:00 dan tashqarida keyingi 09:00 ga
  [CUSTOMER_MARKETING_NOTIFICATION_TYPE, SMS_QUIET_HOURS],
  // BE-136 [taklif]: mijoz o‘zi so‘ragan xabar, lekin savdoga chaqiradi — reklama oynasi bilan bir xil 09:00–18:00
  [BACK_IN_STOCK_NOTIFICATION_TYPE, SMS_QUIET_HOURS],
]);
