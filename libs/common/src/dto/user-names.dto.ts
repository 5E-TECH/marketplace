import { Role } from '../enums';

/**
 * BE-25 (FE-09, FE-16, FE-26): foydalanuvchi ismi va roli ID bo‘yicha — ekranlarda `#ID` o‘rniga ism (operator, omborchi,
 * sotuvchi). Faqat ichki RPC (identity). O‘chirilgan foydalanuvchi ham qaytadi (tarixda ism qolsin); telefon, email yo‘q.
 */
export const IDENTITY_USER_NAMES = 'identity.user.names';

/** Bitta so‘rovda eng ko‘p ID. */
export const USER_NAMES_LIMIT = 500;

/**
 * BE-90 (OPR-10): foydalanuvchi profilidagi til — operator lid kartasida shu tildagi offer skriptini oladi. O‘zi
 * (`PATCH /auth/profile`) yoki admin (`PATCH /admin/users/:id/language`) tanlaydi; sukut — o‘zbek.
 */
export enum UserLanguage {
  UZ = 'uz',
  RU = 'ru',
}

export const DEFAULT_USER_LANGUAGE = UserLanguage.UZ;

export interface UserNameRow {
  id: string;
  /** Ism kiritilmagan — null. */
  name: string | null;
  role: Role;
  /** BE-90: profil tili (eski identity javobida yo‘q bo‘lishi mumkin — o‘zbek deb olinadi). */
  language?: UserLanguage;
  /** Hisob holati — lid o‘tkazsa bo‘ladigan operatorlar ro‘yxati uchun (eski identity javobida yo‘q bo‘lishi mumkin). */
  isActive?: boolean;
  isBlocked?: boolean;
  isDeleted?: boolean;
}
