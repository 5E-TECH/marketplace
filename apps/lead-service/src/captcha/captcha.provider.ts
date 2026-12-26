import { FactoryProvider } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CAPTCHA_VERIFIER, CaptchaVerifier } from './captcha-verifier';
import { SiteverifyCaptchaVerifier } from './siteverify-captcha.verifier';

/**
 * BE-86: adapter `CAPTCHA_PROVIDER` bo‘yicha. Yo‘q, bo‘sh yoki `off` — `null`: captcha so‘ralmaydi, shubhali ariza
 * avvalgidek tekshiruvga tushadi. Yangi provayder (EQ-17) shu yerga qo‘shiladi; qiymatlarni env sxemasi tekshiradi.
 */
export function captchaVerifierOf(
  config: ConfigService,
): CaptchaVerifier | null {
  if (config.get<string>('CAPTCHA_PROVIDER') !== 'siteverify') return null;
  return new SiteverifyCaptchaVerifier(
    config.getOrThrow<string>('CAPTCHA_VERIFY_URL'),
    config.getOrThrow<string>('CAPTCHA_SECRET_KEY'),
  );
}

export const captchaVerifierProvider: FactoryProvider<CaptchaVerifier | null> =
  {
    provide: CAPTCHA_VERIFIER,
    inject: [ConfigService],
    useFactory: captchaVerifierOf,
  };
