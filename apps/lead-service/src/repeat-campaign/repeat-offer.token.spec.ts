import { ConfigService } from '@nestjs/config';
import { unsubscribeToken } from '../marketing-consent';
import {
  repeatLinksConfigured,
  repeatOfferLinkBuilder,
  repeatOfferToken,
  verifyRepeatOfferToken,
} from './repeat-offer.token';

const SECRET = 'be109-test-secret-0123456789abcdef0123';
const env = {
  REPEAT_OFFER_URL: 'https://elchimarket.uz/taklif/',
  MARKETING_UNSUBSCRIBE_URL: 'https://elchimarket.uz/obuna/chiqish',
  MARKETING_UNSUBSCRIBE_SECRET: SECRET,
};

const config = (over: Partial<typeof env> = {}): ConfigService =>
  new ConfigService({ ...env, ...over });

describe('BE-109: shaxsiy havola tokeni', () => {
  it('imzolangan: qayta hisoblansa bir xil, boshqa id, kalit yoki belgida — null', () => {
    const token = repeatOfferToken('42', SECRET);
    expect(token).toMatch(/^42\.[A-Za-z0-9_-]{22}$/);
    expect(repeatOfferToken('42', SECRET)).toBe(token);
    expect(verifyRepeatOfferToken(token, SECRET)).toBe('42');
    expect(verifyRepeatOfferToken(token, `${SECRET}x`)).toBeNull();
    expect(verifyRepeatOfferToken(token, null)).toBeNull();
    for (const bad of [
      token.replace('42.', '43.'),
      `${token}A`,
      `0${token}`,
      '42',
      '',
      undefined,
      { id: '42' },
    ])
      expect(verifyRepeatOfferToken(bad, SECRET)).toBeNull();
  });

  it('obunadan chiqish tokeni bilan almashmaydi (bir kalit, boshqa maqsad)', () => {
    const [id, signature] = unsubscribeToken('42', SECRET).split('.');
    expect(
      verifyRepeatOfferToken(`${id}.${signature.slice(0, 22)}`, SECRET),
    ).toBeNull();
  });

  it('havola faqat https va kalit bilan; obunadan chiqish havolasisiz yuborishga tayyor emas', () => {
    const link = repeatOfferLinkBuilder(config())!;
    expect(link('42')).toBe(
      `https://elchimarket.uz/taklif/${repeatOfferToken('42', SECRET)}`,
    );
    expect(repeatLinksConfigured(config())).toBe(true);
    for (const broken of [
      { REPEAT_OFFER_URL: '' },
      { REPEAT_OFFER_URL: 'http://elchimarket.uz/taklif' },
      { MARKETING_UNSUBSCRIBE_SECRET: 'qisqa' },
      { MARKETING_UNSUBSCRIBE_URL: '' },
    ])
      expect(repeatLinksConfigured(config(broken))).toBe(false);
  });
});
