import { CUSTOMER_MARKETING_NOTIFICATION_TYPE } from '@app/common';

/** BE-136: «Tovar yana sotuvda» SMS i (`notification.type`). */
export const BACK_IN_STOCK_NOTIFICATION_TYPE = 'back_in_stock';

/**
 * BE-87 (TZ 8-bo‘lim «Qo‘ng‘iroq va SMS»): ommaviy (reklama) SMS 18:00–09:00 (Toshkent) oralig‘ida yuborilmaydi.
 * Bu oynada SMS rad etilmaydi — ertasi (yarim tundan keyin bo‘lsa shu kuni) 09:00 ga suriladi [taklif; TC3].
 * Kabinet xabari bunga bog‘liq emas — darhol yoziladi.
 */
export const SMS_QUIET_HOURS = { from: 18, to: 9 } as const;

/** Tinch oyna: `from` soatidan (kiradi) ertasi `to` soatigacha (kirmaydi), Toshkent vaqti. */
export interface SmsQuietHours {
  from: number;
  to: number;
}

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

/** Asia/Tashkent — UTC+5, yozgi vaqt yo‘q. */
const TASHKENT_OFFSET_MS = 5 * 60 * 60 * 1000;

/**
 * Hozir tinch oynami: ha — SMS yuborilishi mumkin bo‘lgan eng yaqin `quiet.to` (sukutda 09:00, Toshkent) lahzasi;
 * yo‘q — null. `quiet.from` (sukutda 18:00) ning o‘zi oynaga kiradi, `quiet.to` ning o‘zi kirmaydi.
 */
export function smsQuietUntil(
  now: Date,
  quiet: SmsQuietHours = SMS_QUIET_HOURS,
): Date | null {
  const local = new Date(now.getTime() + TASHKENT_OFFSET_MS);
  const hour = local.getUTCHours();
  if (hour >= quiet.to && hour < quiet.from) return null;
  const nextDay = hour >= quiet.from ? 1 : 0;
  return new Date(
    Date.UTC(
      local.getUTCFullYear(),
      local.getUTCMonth(),
      local.getUTCDate() + nextDay,
      quiet.to,
    ) - TASHKENT_OFFSET_MS,
  );
}
