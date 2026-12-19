import {
  missingOfferScripts,
  offerScriptsMissingMessage,
  offerScriptsRequired,
  UserLanguage,
} from '@app/common';
import { pickCallScript } from './offer-script';

describe('BE-90 (OPR-10): operator tilidagi skript', () => {
  const both = { callScript: 'Assalomu alaykum', callScriptRu: 'Здравствуйте' };

  it('ru operator — ruscha; uz operator — o‘zbekcha', () => {
    expect(pickCallScript(both, UserLanguage.RU)).toEqual({
      text: 'Здравствуйте',
      language: UserLanguage.RU,
    });
    expect(pickCallScript(both, UserLanguage.UZ)).toEqual({
      text: 'Assalomu alaykum',
      language: UserLanguage.UZ,
    });
  });

  it('ru bo‘sh yoki probel — o‘zbekcha; uz bo‘sh — uz operatorga rus matni berilmaydi', () => {
    for (const callScriptRu of [null, '', '  \n'])
      expect(
        pickCallScript({ callScript: 'Salom', callScriptRu }, UserLanguage.RU),
      ).toEqual({ text: 'Salom', language: UserLanguage.UZ });
    expect(
      pickCallScript(
        { callScript: null, callScriptRu: 'Привет' },
        UserLanguage.UZ,
      ),
    ).toEqual({ text: null, language: null });
    expect(pickCallScript(null, UserLanguage.RU)).toEqual({
      text: null,
      language: null,
    });
  });
});

describe('BE-90 (OPR-10): bayroq va yetishmayotgan skriptlar', () => {
  it('bayroq faqat on/true da yoqiladi (sukut o‘chiq)', () => {
    for (const v of ['on', 'true', ' ON ', 'True'])
      expect(offerScriptsRequired(v)).toBe(true);
    for (const v of [undefined, null, '', 'off', 'false', '1', 'yes'])
      expect(offerScriptsRequired(v)).toBe(false);
  });

  it('yetishmayotgan skriptlar va xabar', () => {
    expect(
      missingOfferScripts({ callScript: 'Salom', callScriptRu: 'Привет' }),
    ).toEqual([]);
    expect(
      missingOfferScripts({ callScript: 'Salom', callScriptRu: ' ' }),
    ).toEqual([UserLanguage.RU]);
    expect(missingOfferScripts(null)).toEqual([
      UserLanguage.UZ,
      UserLanguage.RU,
    ]);
    expect(offerScriptsMissingMessage([UserLanguage.RU])).toMatch(
      /OPR-10.*rus skripti kiritilmagan/,
    );
    expect(
      offerScriptsMissingMessage([UserLanguage.UZ, UserLanguage.RU]),
    ).toMatch(/o‘zbek va rus skripti/);
  });
});
