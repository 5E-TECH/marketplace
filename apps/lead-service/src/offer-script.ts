import { UserLanguage } from '@app/common';
import { OfferContent } from './entities';

export interface PickedCallScript {
  text: string | null;
  /** Qaytgan skript tili; skript umuman yo‘q — null. */
  language: UserLanguage | null;
}

/**
 * BE-90 (OPR-10): operator tilidagi suhbat skripti. Rus tilidagi operatorga rus skripti, u bo‘sh bo‘lsa — o‘zbekchasi
 * [taklif: bo‘sh karta o‘rniga o‘zbekcha]; o‘zbek operatorga doim o‘zbekchasi (rus skripti o‘zbekchaning o‘rnini bosmaydi).
 */
export function pickCallScript(
  content: Pick<OfferContent, 'callScript' | 'callScriptRu'> | null,
  language: UserLanguage,
): PickedCallScript {
  const ru = content?.callScriptRu?.trim() ? content.callScriptRu : null;
  const uz = content?.callScript?.trim() ? content.callScript : null;
  if (language === UserLanguage.RU && ru)
    return { text: ru, language: UserLanguage.RU };
  return uz
    ? { text: uz, language: UserLanguage.UZ }
    : { text: null, language: null };
}
