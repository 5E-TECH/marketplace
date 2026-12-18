import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

/** Landing qabul qiluvchisi shu vaqtda javob bermasa — kutilmaydi (admin javobi kechikmasin). */
export const LANDING_REVALIDATE_TIMEOUT_MS = 2_000;

/**
 * BE-55 (SF-03): admin sahifani to‘xtatgan yoki qayta ochganda landing (Storefront, ISR) keshini darhol yangilash
 * so‘rovi. `LANDING_REVALIDATE_URL` va `LANDING_REVALIDATE_SECRET` berilmasa — o‘tkazib yuboriladi (landing 2×60 s
 * ichida o‘zi yangilanadi). Xato faqat logga: admin amali bekor bo‘lmaydi. Logda URL yo‘li va kalit yo‘q — faqat host.
 */
@Injectable()
export class LandingRevalidateService {
  private readonly logger = new Logger(LandingRevalidateService.name);

  constructor(private readonly config: ConfigService) {}

  async revalidate(code: string): Promise<void> {
    const url = this.config.get<string>('LANDING_REVALIDATE_URL')?.trim();
    const secret = this.config.get<string>('LANDING_REVALIDATE_SECRET')?.trim();
    if (!url || !secret) return;
    let host = '-';
    try {
      host = new URL(url).host;
    } catch {
      // URL env tekshiruvidan o‘tgan; bu yerga yetmaydi
    }
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-revalidate-secret': secret,
        },
        body: JSON.stringify({ codes: [code] }),
        signal: AbortSignal.timeout(LANDING_REVALIDATE_TIMEOUT_MS),
        redirect: 'error',
      });
      await response.body?.cancel().catch(() => undefined);
      if (!response.ok)
        this.logger.warn(
          `landing revalidate failed host=${host} status=${response.status}`,
        );
    } catch (error) {
      this.logger.warn(
        `landing revalidate failed host=${host} status=${(error as Error)?.name ?? 'Error'}`,
      );
    }
  }
}
