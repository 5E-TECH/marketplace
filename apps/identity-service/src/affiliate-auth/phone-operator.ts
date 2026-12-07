import { ConfigService } from '@nestjs/config';

/** Kirish raqami: +998 va 9 raqam. */
export const LOGIN_PHONE_PATTERN = /^\+998\d{9}$/;

/** SMS kod yuboriladigan raqam O‘zbekiston mobil operatoriniki emas (sotuvchi kirishi, kirish raqamini almashtirish). */
export const PHONE_OPERATOR_INVALID_MESSAGE =
  'Raqam O‘zbekiston mobil operatoriniki emas';

/**
 * SMS kod bilan kira oladigan raqam: format va lid qoidasi bilan bir xil operator kodlari (`LEAD_PHONE_OPERATOR_CODES`,
 * LID-2); kodlar berilmasa — faqat format. BE-06 kirishi, optovik kabineti (BE-30) va kirish raqamini almashtirish
 * (BE-25 13-tur) bitta qoidadan foydalanadi.
 */
export function isAllowedOperatorPhone(
  phone: string,
  config: Pick<ConfigService, 'get'>,
): boolean {
  if (!LOGIN_PHONE_PATTERN.test(phone)) return false;
  const codes = (config.get<string>('LEAD_PHONE_OPERATOR_CODES') ?? '')
    .split(',')
    .map((c) => c.trim())
    .filter(Boolean);
  return !codes.length || codes.includes(phone.slice(4, 6));
}
