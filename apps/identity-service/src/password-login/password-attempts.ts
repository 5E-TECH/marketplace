import { HttpStatus } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { BusinessException, ErrorCode } from '@app/common';

/** Ketma-ket noto‘g‘ri parollar soni va blok muddati [taklif]; IP chegarasi (daqiqada 5) — gatewayda. */
export const PASSWORD_MAX_FAILED = 10;
export const PASSWORD_BLOCK_SECONDS = 900;

/** `identity.otp_state.purpose` — SMS kod hisoblaridan alohida. */
export const PASSWORD_ATTEMPT = {
  LOGIN: 'PASSWORD_LOGIN',
  CHANGE: 'PASSWORD_CHANGE',
} as const;
type AttemptPurpose = (typeof PASSWORD_ATTEMPT)[keyof typeof PASSWORD_ATTEMPT];

type Queryable = Pick<DataSource, 'query'>;

/**
 * BE-140: urinishni parol tekshirilishidan OLDIN bitta SQL bilan band qiladi — parallel so‘rovlar chegaradan oshib
 * ketmaydi. Hisob raqam bo‘yicha: ro‘yxatda yo‘q raqam ham xuddi shunday bloklanadi (javobdan hisob borligi
 * bilinmaydi). Oxirgi urinishdan 15 daqiqa o‘tsa hisob boshidan. Qaytaradi: 0 — tekshirish mumkin, aks holda blok
 * tugashigacha qolgan soniya.
 *
 * `key` (`otp_state.phone` ustuni): LOGIN — telefon raqami, CHANGE (parol va kirish raqamini almashtirish) —
 * foydalanuvchi ID si: xodim raqamini o‘zi almashtira oladi, raqam bo‘yicha hisob har almashtirishda boshidan ketardi.
 */
export async function reservePasswordAttempt(
  db: Queryable,
  key: string,
  purpose: AttemptPurpose,
): Promise<number> {
  const count = `CASE WHEN s.blocked_until IS NOT NULL OR s.updated_at < now() - make_interval(secs => $4)
                      THEN 1 ELSE s.failed_count + 1 END`;
  const reserved = (await db.query(
    `INSERT INTO identity.otp_state AS s (phone, purpose, failed_count) VALUES ($1, $2, 1)
     ON CONFLICT (phone, purpose) DO UPDATE
        SET failed_count = ${count},
            blocked_until = CASE WHEN ${count} >= $3 THEN now() + make_interval(secs => $4) END,
            updated_at = now()
      WHERE s.blocked_until IS NULL OR s.blocked_until <= now()
     RETURNING failed_count`,
    [key, purpose, PASSWORD_MAX_FAILED, PASSWORD_BLOCK_SECONDS],
  )) as unknown[];
  if (reserved.length) return 0;
  const [state] = (await db.query(
    `SELECT EXTRACT(EPOCH FROM blocked_until - now())::float8 AS wait
       FROM identity.otp_state WHERE phone = $1 AND purpose = $2`,
    [key, purpose],
  )) as Array<{ wait: number | null }>;
  return Math.max(1, Math.ceil(Number(state?.wait ?? 1)));
}

/** Parol to‘g‘ri yoki admin parolni tikladi — hisob va blok nolga. */
export async function clearPasswordAttempts(
  db: Queryable,
  keys: readonly string[],
  purposes: readonly AttemptPurpose[] = Object.values(PASSWORD_ATTEMPT),
): Promise<void> {
  await db.query(
    `DELETE FROM identity.otp_state WHERE phone = ANY($1) AND purpose = ANY($2)`,
    [keys, purposes],
  );
}

export function passwordAttemptsBlocked(
  retryAfterSeconds: number,
): BusinessException {
  return new BusinessException(
    'Ko‘p marta noto‘g‘ri parol kiritildi — birozdan keyin qayta urining',
    ErrorCode.RATE_LIMITED,
    HttpStatus.TOO_MANY_REQUESTS,
    { retryAfterSeconds },
  );
}
