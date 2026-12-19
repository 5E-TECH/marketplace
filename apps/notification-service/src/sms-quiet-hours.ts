/**
 * BE-87 (TZ 8-bo‘lim «Qo‘ng‘iroq va SMS»): ommaviy (reklama) SMS 18:00–09:00 (Toshkent) oralig‘ida yuborilmaydi.
 * Bu oynada SMS rad etilmaydi — ertasi (yarim tundan keyin bo‘lsa shu kuni) 09:00 ga suriladi [taklif; TC3].
 * Kabinet xabari bunga bog‘liq emas — darhol yoziladi.
 */
export const SMS_QUIET_HOURS = { from: 18, to: 9 } as const;

/**
 * Tinch oyna qo‘llanadigan xabar turlari. Tranzaksion SMS (kirish kodi, buyurtma holati, to‘lov) kechasi ham ketadi —
 * ular bu ro‘yxatda yo‘q.
 */
export const SMS_QUIET_TYPES: ReadonlySet<string> = new Set(['broadcast']);

/** Asia/Tashkent — UTC+5, yozgi vaqt yo‘q. */
const TASHKENT_OFFSET_MS = 5 * 60 * 60 * 1000;

/**
 * Hozir tinch oynami: ha — SMS yuborilishi mumkin bo‘lgan eng yaqin 09:00 (Toshkent) lahzasi; yo‘q — null.
 * 18:00 ning o‘zi oynaga kiradi, 09:00 ning o‘zi kirmaydi.
 */
export function smsQuietUntil(now: Date): Date | null {
  const local = new Date(now.getTime() + TASHKENT_OFFSET_MS);
  const hour = local.getUTCHours();
  if (hour >= SMS_QUIET_HOURS.to && hour < SMS_QUIET_HOURS.from) return null;
  const nextDay = hour >= SMS_QUIET_HOURS.from ? 1 : 0;
  return new Date(
    Date.UTC(
      local.getUTCFullYear(),
      local.getUTCMonth(),
      local.getUTCDate() + nextDay,
      SMS_QUIET_HOURS.to,
    ) - TASHKENT_OFFSET_MS,
  );
}
