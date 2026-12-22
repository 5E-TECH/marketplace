import { applyDecorators } from '@nestjs/common';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';

/** Provayder tokenlari 2–4 ming belgigacha bo‘ladi [taklif]. */
export const LEAD_CAPTCHA_TOKEN_MAX = 4096;

/** BE-86 (LID-6): `captchaToken` — `428 CAPTCHA_REQUIRED` dan keyingi qayta yuborishda; bo‘sh — yuborilmagan. */
export function LeadCaptchaTokenField(): PropertyDecorator {
  return applyDecorators(
    ApiPropertyOptional({
      type: String,
      maxLength: LEAD_CAPTCHA_TOKEN_MAX,
      description:
        'Captcha vidjeti bergan token (BE-86). Faqat `428 CAPTCHA_REQUIRED` dan keyin yuboriladi; oddiy arizada ' +
        'e’tiborga olinmaydi. To‘g‘ri token — lid navbatga, yaroqsiz token — `400 CAPTCHA_INVALID`',
    }),
    Transform(({ value }: { value: unknown }) =>
      typeof value === 'string' ? value.trim() || undefined : value,
    ),
    IsOptional(),
    IsString({ message: 'captchaToken satr bo‘lishi kerak' }),
    MaxLength(LEAD_CAPTCHA_TOKEN_MAX, {
      message: `captchaToken ${LEAD_CAPTCHA_TOKEN_MAX} belgidan oshmasligi kerak`,
    }),
  );
}

/** BE-86: mijozda captcha ishlamadi — lid tekshiruvga tushadi, yo‘qolmaydi. */
export function LeadCaptchaUnavailableField(): PropertyDecorator {
  return applyDecorators(
    ApiPropertyOptional({
      type: Boolean,
      description:
        '`428 CAPTCHA_REQUIRED` dan keyin captcha’ni ko‘rsatib bo‘lmasa (JS o‘chiq, vidjet yuklanmadi) — `true` va ' +
        '`captchaToken` siz qayta yuboriladi: lid yoziladi, lekin tekshiruvga tushadi (BE-86)',
    }),
    IsOptional(),
    IsBoolean({ message: 'captchaUnavailable true yoki false bo‘lishi kerak' }),
  );
}
