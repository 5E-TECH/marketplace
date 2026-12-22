import { Logger } from '@nestjs/common';
import { CaptchaResult, CaptchaVerifier } from './captcha-verifier';

/** Provayder shu vaqtda javob bermasa kutilmaydi: lid tekshiruvga tushadi (gateway RPC chegarasi — 10 s) [taklif]. */
export const CAPTCHA_VERIFY_TIMEOUT_MS = 3_000;

/** Tokenning o‘zi yaroqsizligini bildiradigan kodlar; boshqa kod (kalit, so‘rov, ichki xato) — bizning tomonda xato. */
const TOKEN_ERROR_CODES: readonly string[] = [
  'missing-input-response',
  'invalid-input-response',
  'timeout-or-duplicate',
  'expired-input-response',
  'already-seen-response',
  'invalid-or-already-seen-response',
];

/**
 * `siteverify` shakli (BE-86, [taklif]): form `secret` + `response` → JSON `{success, error-codes}`. Turnstile, hCaptcha
 * va reCAPTCHA v2 shu shaklda ishlaydi. Mijoz IP si provayderga yuborilmaydi. Logga token va kalit yozilmaydi.
 */
export class SiteverifyCaptchaVerifier implements CaptchaVerifier {
  private readonly logger = new Logger(SiteverifyCaptchaVerifier.name);

  constructor(
    private readonly url: string,
    private readonly secret: string,
  ) {}

  async verify(token: string): Promise<CaptchaResult> {
    let status: number;
    let body: unknown;
    try {
      const response = await fetch(this.url, {
        method: 'POST',
        body: new URLSearchParams({ secret: this.secret, response: token }),
        signal: AbortSignal.timeout(CAPTCHA_VERIFY_TIMEOUT_MS),
        redirect: 'error',
      });
      status = response.status;
      body = await response.json();
    } catch (error) {
      return this.unavailable((error as Error)?.name ?? 'Error');
    }
    const answer = (body ?? {}) as Record<string, unknown>;
    if (status >= 500 || typeof answer.success !== 'boolean')
      return this.unavailable(`status=${status}`);
    if (answer.success) return CaptchaResult.VALID;
    const codes = Array.isArray(answer['error-codes'])
      ? answer['error-codes'].map(String)
      : [];
    // Kodsiz rad — faqat muvaffaqiyatli javobda token xatosi: 401/403/429 — manzil, kalit yoki chegara muammosi
    const tokenRejected = codes.length
      ? codes.every((code) => TOKEN_ERROR_CODES.includes(code))
      : status < 300;
    if (tokenRejected) return CaptchaResult.INVALID;
    return this.unavailable(
      `status=${status} error-codes=${codes.join(',').slice(0, 200)}`,
    );
  }

  private unavailable(reason: string): CaptchaResult {
    this.logger.error(`captcha tekshirilmadi: ${reason}`);
    return CaptchaResult.UNAVAILABLE;
  }
}
