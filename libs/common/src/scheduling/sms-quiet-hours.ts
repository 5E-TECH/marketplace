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
