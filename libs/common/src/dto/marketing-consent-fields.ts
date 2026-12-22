import { applyDecorators } from '@nestjs/common';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsOptional } from 'class-validator';

/**
 * BE-108 (SAYT-4, TZ 6.11): mijozga ko‘rsatiladigan reklama roziligi matni — versiyalar. Har yozuvda mijoz rozi
 * bo‘lgan versiya saqlanadi (TC4). Yangi matn — YANGI versiya qo‘shiladi, eskisi o‘chirilmaydi (eski rozilikning
 * matni shu ro‘yxatdan topiladi).
 *
 * Hozirgi matn — VAQTINCHALIK [taklif]: yakuniy matn yuristdan keladi (EQ-29; ega qarori 2026-12-22, 13-savol).
 * Kelgach: yangi versiya qo‘shiladi va `MARKETING_CONSENT_CURRENT_VERSION` unga o‘tkaziladi.
 */
export const MARKETING_CONSENT_TEXTS: Readonly<
  Record<string, { text: string; provisional: boolean }>
> = Object.freeze({
  'marketing-2026-12-22-taklif': {
    text:
      'Elchi Marketplace va hamkor sotuvchilardan aksiya, chegirma va yangi mahsulotlar haqida SMS olishga roziman. ' +
      'Istalgan vaqtda SMS dagi havola orqali yoki STOP deb javob yozib obunadan chiqishim mumkin.',
    provisional: true,
  },
});

/** Formada ko‘rsatiladigan joriy versiya (`GET /marketing-consent`). */
export const MARKETING_CONSENT_CURRENT_VERSION = 'marketing-2026-12-22-taklif';

export const MARKETING_CONSENT_VERSIONS: readonly string[] = Object.freeze(
  Object.keys(MARKETING_CONSENT_TEXTS),
);

/**
 * Sotuvchi sahifasi (`POST /leads`) va sayt (`POST /storefront/orders`) formasidagi ixtiyoriy reklama roziligi
 * maydonlari. Ikkalasi ham ixtiyoriy — yuborilmasa avvalgi xatti-harakat o‘zgarmaydi (rozilik yozilmaydi).
 */
export function MarketingConsentFlagField(): PropertyDecorator {
  return applyDecorators(
    ApiPropertyOptional({
      type: Boolean,
      example: true,
      description:
        'BE-108: mijoz reklama SMS olishga rozi (alohida, oldindan belgilanmagan katakcha). Yo‘q yoki false — ' +
        'rozilik yozilmaydi, ariza odatdagidek qabul qilinadi',
    }),
    IsOptional(),
    IsBoolean(),
  );
}

export function MarketingConsentVersionField(): PropertyDecorator {
  return applyDecorators(
    ApiPropertyOptional({
      enum: MARKETING_CONSENT_VERSIONS,
      example: MARKETING_CONSENT_CURRENT_VERSION,
      description:
        'BE-108: mijozga ko‘rsatilgan reklama roziligi matni versiyasi (`GET /marketing-consent`). ' +
        'Berilmasa — joriy versiya yoziladi',
    }),
    IsOptional(),
    IsIn(MARKETING_CONSENT_VERSIONS),
  );
}
