import { BadRequestException } from '@nestjs/common';
import { MARKETING_CONSENT_CURRENT_VERSION } from '@app/common';
import {
  formMarketingConsentVersion,
  isStopReply,
  normalizeUzPhone,
  unsubscribeToken,
  verifyUnsubscribeToken,
} from './marketing-consent';

const SECRET = 'be108-unit-secret-0123456789abcdef01234';

describe('BE-108 reklama roziligi — sof funksiyalar', () => {
  it('forma: belgilanmagan — null; versiyasiz — joriy; noma’lum — 400', () => {
    expect(formMarketingConsentVersion({})).toBeNull();
    expect(formMarketingConsentVersion({ marketingConsent: false })).toBeNull();
    // faqat haqiqiy `true` (satr "true" emas)
    expect(
      formMarketingConsentVersion({ marketingConsent: 'true' }),
    ).toBeNull();
    expect(formMarketingConsentVersion({ marketingConsent: true })).toBe(
      MARKETING_CONSENT_CURRENT_VERSION,
    );
    expect(() =>
      formMarketingConsentVersion({
        marketingConsent: true,
        marketingConsentVersion: 'toString',
      }),
    ).toThrow(BadRequestException);
  });

  it('token: imzo tekshiriladi, boshqa id yoki kalit bilan o‘tmaydi', () => {
    const token = unsubscribeToken('42', SECRET);
    expect(token).toMatch(/^42\.[A-Za-z0-9_-]{32}$/);
    expect(verifyUnsubscribeToken(token, SECRET)).toBe('42');
    expect(verifyUnsubscribeToken(token, `${SECRET}x`)).toBeNull();
    expect(
      verifyUnsubscribeToken(token.replace(/^42\./, '43.'), SECRET),
    ).toBeNull();
    expect(
      verifyUnsubscribeToken(`0.${token.split('.')[1]}`, SECRET),
    ).toBeNull();
    expect(verifyUnsubscribeToken('', SECRET)).toBeNull();
  });

  it.each([
    ['STOP', true],
    ['stop', true],
    [' Stop! ', true],
    ['СТОП', true],
    ['стоп пожалуйста', true],
    ['STOPPER', false],
    ['iltimos stop', false],
    ['', false],
  ])('STOP javobi %p → %p', (text, expected) => {
    expect(isStopReply(text)).toBe(expected);
  });

  it.each([
    ['+998901234567', '+998901234567'],
    ['998901234567', '+998901234567'],
    ['+998 (90) 123-45-67', '+998901234567'],
    ['901234567', null],
    ['+79001234567', null],
  ])('raqam %p → %p', (raw, expected) => {
    expect(normalizeUzPhone(raw)).toBe(expected);
  });
});
