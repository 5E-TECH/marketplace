import { HttpStatus } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import { BusinessException, ErrorCode, Role } from '@app/common';
import type { User } from '../entities/user.entity';
import { isFreelanceOperator } from '../operator-application/freelance-operator';

/**
 * BE-140 (ega qarori 2026-12-23): sotuvchi va optovik SMS kod bilan kiradimi (`on|off|true|false`). Berilmasa — yoqiq,
 * ya’ni BE-06/BE-30 tartibi. O‘chiq (MVP) — ular ham telefon va parol bilan kiradi, hisobni superadmin ochadi. Faqat
 * identity-service o‘qiydi; mijoz kirishi (`customer-auth`) va mijoz SMS lariga ta’siri yo‘q.
 */
export const SMS_LOGIN_ENV = 'SMS_LOGIN';

/** SMS kod bilan kiradigan rollar (FE-04: «sotuvchi va optovik kirishi»); xodim doim parol bilan kiradi. */
const SMS_LOGIN_ROLES: ReadonlySet<Role> = new Set([
  Role.AFFILIATE,
  Role.WHOLESALER,
]);

type LoginUser = Pick<User, 'role'> & Partial<Pick<User, 'employment'>>;

/** SMS kod bilan kiradimi: yuqoridagi rollar va o‘zi ro‘yxatdan o‘tgan (YaTT) operator (BE-80). Shtatdagi — parol bilan. */
export function signsInBySms(user: LoginUser): boolean {
  return SMS_LOGIN_ROLES.has(user.role) || isFreelanceOperator(user);
}

export function smsLoginEnabled(
  config: Pick<ConfigService, 'get'> | undefined,
): boolean {
  const flag = String(config?.get<string>(SMS_LOGIN_ENV) ?? '')
    .trim()
    .toLowerCase();
  return flag !== 'off' && flag !== 'false';
}

export const SMS_LOGIN_DISABLED_MESSAGE =
  'SMS kod vaqtincha o‘chiq — telefon va parol bilan kiring. Hisob va parolni administrator beradi';

/** SMS o‘chiq rejimda SMS yo‘li yopiq: 409 `SMS_LOGIN_DISABLED`, hamma raqamga bir xil (bazaga murojaatdan oldin). */
export function assertSmsLoginEnabled(
  config: Pick<ConfigService, 'get'>,
  message: string = SMS_LOGIN_DISABLED_MESSAGE,
): void {
  if (!smsLoginEnabled(config))
    throw new BusinessException(
      message,
      ErrorCode.SMS_LOGIN_DISABLED,
      HttpStatus.CONFLICT,
    );
}

/**
 * Sotuvchi va optovikning parol yo‘llari (hisob ochish, parolni almashtirish) faqat SMS o‘chiq rejimda: aks holda 409
 * `SMS_LOGIN_ENABLED`. Xodimga taalluqli emas.
 */
export function assertSmsLoginDisabled(
  config: Pick<ConfigService, 'get'>,
): void {
  if (smsLoginEnabled(config))
    throw new BusinessException(
      'Sotuvchi va optovik SMS kod bilan kiradi — parol ishlatilmaydi',
      ErrorCode.SMS_LOGIN_ENABLED,
      HttpStatus.CONFLICT,
    );
}

/**
 * SMS yoqiq rejimda SMS o‘chiq paytda berilgan parol ishlamaydi: uni admin bergan (yoki shu rejimda almashtirilgan),
 * endi kirish yana SMS kod bilan. Boshqa parollarga tegilmaydi — avvalgi tartib.
 */
export function passwordClosed(
  user: LoginUser & Pick<User, 'smsOffPasswordAt'>,
  smsLogin: boolean,
): boolean {
  return smsLogin && signsInBySms(user) && !!user.smsOffPasswordAt;
}

/**
 * SMS yoqiq rejimda vaqtinchalik parol bilan ochilgan sessiya ham yopiq. Parol tiklanganda hamma sessiya bekor bo‘ladi,
 * demak belgi turganda ochiq sessiya faqat shu parol bilan ochilgan; SMS kod bilan kirish belgini olib tashlaydi. Aks
 * holda parolni bilgan odam (masalan admin) rejim almashgach parolni almashtirmasdan to‘liq sessiyaga ega bo‘lardi.
 */
export function temporarySessionClosed(
  user: LoginUser & Pick<User, 'mustChangePassword'>,
  smsLogin: boolean,
): boolean {
  return smsLogin && signsInBySms(user) && !!user.mustChangePassword;
}

/** Vaqtinchalik parol almashtirilishi shartmi. Faqat SMS o‘chiq rejimda: SMS bilan kirganda parol so‘ralmaydi. */
export function passwordChangeRequired(
  user: LoginUser & Pick<User, 'mustChangePassword'>,
  smsLogin: boolean,
): boolean {
  return !smsLogin && signsInBySms(user) && !!user.mustChangePassword;
}
