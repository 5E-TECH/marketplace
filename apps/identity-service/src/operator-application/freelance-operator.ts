import { OperatorEmployment, Role } from '@app/common';
import type { User } from '../entities/user.entity';

type Employed = Pick<User, 'role'> & Partial<Pick<User, 'employment'>>;

/** BE-80: shtatdan tashqari (YaTT) operator — o‘zi SMS kod bilan ro‘yxatdan o‘tgan. */
export function isFreelanceOperator(user: Employed): boolean {
  return (
    user.role === Role.OPERATOR_LEAD &&
    user.employment === OperatorEmployment.FREELANCE
  );
}

/**
 * YaTT operator arizasi tasdiqlanmagan (yuborilmagan, tekshiruvda, rad etilgan yoki tasdig‘i qaytarilgan). Belgi —
 * `is_active = false`: uni faqat admin tasdig‘i yoqadi (`OperatorReviewService`), shuning uchun «faol operator» so‘ragan
 * hamma joy (taqsimlash ro‘yxati, xabarlar) uni o‘zi chetda qoldiradi.
 */
export function awaitingApproval(
  user: Employed & Pick<User, 'isActive'>,
): boolean {
  return isFreelanceOperator(user) && !user.isActive;
}

/**
 * Sessiya ochsa bo‘ladimi: faol hisob yoki tasdiqlanmagan YaTT operator — u arizasini ko‘rish va qayta yuborish uchun
 * kiradi, qolgan yo‘llarni gateway 403 `OPERATOR_NOT_APPROVED` qiladi.
 */
export function maySignIn(user: Employed & Pick<User, 'isActive'>): boolean {
  return user.isActive || isFreelanceOperator(user);
}
