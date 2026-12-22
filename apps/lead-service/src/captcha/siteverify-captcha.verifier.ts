import { Logger } from '@nestjs/common';
import { CaptchaResult, CaptchaVerifier } from './captcha-verifier';

/** Provayder shu vaqtda javob bermasa kutilmaydi: lid tekshiruvga tushadi (gateway RPC chegarasi — 10 s) [taklif]. */
export const CAPTCHA_VERIFY_TIMEOUT_MS = 3_000;

/** Provayder javobi bir necha yuz bayt; bundan katta javob o‘qilmaydi (noto‘g‘ri manzil xotirani to‘ldirmasin). */
export const CAPTCHA_RESPONSE_MAX_BYTES = 64 * 1024;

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
    private readonly timeoutMs = CAPTCHA_VERIFY_TIMEOUT_MS,
  ) {}

  async verify(token: string): Promise<CaptchaResult> {
    let status: number;
    let body: unknown;
    try {
      ({ status, body } = await this.request(token));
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

  /**
   * Vaqt chegarasi javob tanasiga ham o‘z taymeri bilan qo‘llanadi: Node’da `fetch` signali sarlavha kelgandan keyin
   * (GC dan so‘ng) uzilib qolishi mumkin, unda kutish gateway chegarasidan (10 s) oshib ketardi.
   */
  private async request(
    token: string,
  ): Promise<{ status: number; body: unknown }> {
    const abort = new AbortController();
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new DOMException('captcha javobi kechikdi', 'TimeoutError'));
        abort.abort();
      }, this.timeoutMs);
    });
    try {
      const response = await Promise.race([
        fetch(this.url, {
          method: 'POST',
          body: new URLSearchParams({ secret: this.secret, response: token }),
          signal: abort.signal,
          redirect: 'error',
        }),
        deadline,
      ]);
      reader = response.body?.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      while (reader) {
        const { done, value } = await Promise.race([reader.read(), deadline]);
        if (done) break;
        size += value.byteLength;
        if (size > CAPTCHA_RESPONSE_MAX_BYTES)
          throw new RangeError('captcha javobi juda katta');
        chunks.push(value);
      }
      return {
        status: response.status,
        body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
      };
    } finally {
      clearTimeout(timer);
      void reader?.cancel().catch(() => undefined);
    }
  }

  private unavailable(reason: string): CaptchaResult {
    this.logger.error(`captcha tekshirilmadi: ${reason}`);
    return CaptchaResult.UNAVAILABLE;
  }
}
