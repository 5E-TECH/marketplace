import { HttpStatus } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { BusinessException, ErrorCode } from '@app/common';

/**
 * Raqam va maqsad bo‘yicha SMS kod chegarasi. `OtpGuardService.issueWithExpiry` dan KEYIN, o‘sha tranzaksiyada (uning
 * qulfi ostida) chaqiriladi: parallel so‘rovlar chegaradan o‘tib ketmaydi; oshsa — 429, tranzaksiya qaytadi va avvalgi
 * kod o‘z kuchida qoladi.
 *
 * `CustomerAuthService.assertSendAllowed` (BE-107) bilan bir qoida — kirish oqimi BE-140 da o‘zgarayotgani uchun u
 * yerga tegilmadi, keyin shu funksiyaga o‘tkaziladi.
 */
export async function assertOtpSendAllowed(
  m: EntityManager,
  phone: string,
  purpose: string,
  limits: ReadonlyArray<{ windowSeconds: number; max: number }>,
): Promise<void> {
  const rows = (await m.query(
    `SELECT EXTRACT(EPOCH FROM now() - created_at)::float8 AS age
       FROM identity.verification_code
      WHERE phone = $1 AND purpose = $2 AND created_at > now() - make_interval(secs => $3)
      ORDER BY created_at DESC LIMIT $4`,
    [
      phone,
      purpose,
      Math.max(...limits.map((limit) => limit.windowSeconds)),
      Math.max(...limits.map((limit) => limit.max)) + 1,
    ],
  )) as Array<{ age: number }>;
  const waits = limits.map(({ windowSeconds, max }) => {
    // yangi kod bilan birga `max` dan oshgan birinchi qator; u oynadan chiqquncha kutiladi
    const over = rows[max];
    return over ? windowSeconds - Number(over.age) : 0;
  });
  const wait = Math.ceil(Math.max(...waits));
  if (wait > 0)
    throw new BusinessException(
      'Bu raqamga kod yaqinda yuborilgan — birozdan keyin qayta so‘rang',
      ErrorCode.RATE_LIMITED,
      HttpStatus.TOO_MANY_REQUESTS,
      { retryAfterSeconds: wait },
    );
}
