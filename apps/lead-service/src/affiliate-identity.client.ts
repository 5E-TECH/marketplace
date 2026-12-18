import { HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ClientProxy } from '@nestjs/microservices';
import { firstValueFrom, timeout } from 'rxjs';
import { RmqClient, sendRpc } from '@app/common';

/** BE-55: sahifani qayta ochishda sotuvchi holati qulf ichida so‘raladi — uzoq kutilmaydi [taklif: 3 s]. */
export const AFFILIATE_BLOCK_CHECK_TIMEOUT_MS = 3_000;

/**
 * Sotuvchining profil telefoni (BE-35: «sotuvchi raqami mijoz sifatida», TZ 7). identity-service dagi mavjud
 * `identity.user.admin-get` RPC si; javobdan faqat telefon olinadi.
 */
@Injectable()
export class AffiliateIdentityClient {
  constructor(
    @Inject(RmqClient.IDENTITY) private readonly identity: ClientProxy,
  ) {}

  async phoneOf(affiliateId: string): Promise<string | null> {
    const user = await sendRpc<{ phone?: string | null } | null>(
      this.identity,
      { cmd: 'identity.user.admin-get' },
      { userId: affiliateId },
    );
    return user?.phone ?? null;
  }

  /**
   * BE-55: sotuvchi bloklangan yoki o‘chirilganmi. Identity «topilmadi» (409 — o‘chirilgan yoki yo‘q) — true; boshqa
   * xato va 3 s ichida javob yo‘qligi — tashlanadi (chaqiruvchi o‘zgarishsiz 503 qaytaradi).
   */
  async isBlocked(affiliateId: string): Promise<boolean> {
    try {
      const user = await firstValueFrom(
        this.identity
          .send<{
            isBlocked?: boolean;
            isDeleted?: boolean;
          } | null>({ cmd: 'identity.user.admin-get' }, { userId: affiliateId })
          .pipe(timeout(AFFILIATE_BLOCK_CHECK_TIMEOUT_MS)),
      );
      return !user || user.isBlocked === true || user.isDeleted === true;
    } catch (err) {
      const e = err as { statusCode?: unknown; status?: unknown };
      const status =
        err instanceof HttpException
          ? err.getStatus()
          : (e?.statusCode ?? e?.status);
      if (status === HttpStatus.CONFLICT) return true;
      throw err;
    }
  }
}

/** Raqamni solishtirish uchun: O‘zbekiston raqamining oxirgi 9 raqami (+998 / 998 / 0 boshlanishidan qat’i nazar). */
export const phoneKey = (phone: string | null | undefined): string | null => {
  const digits = String(phone ?? '').replace(/\D/g, '');
  return digits.length >= 9 ? digits.slice(-9) : null;
};
