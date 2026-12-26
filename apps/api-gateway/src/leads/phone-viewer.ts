import { LeadPhoneViewer, Role } from '@app/common';

/**
 * BE-139: karta so‘ralganda kim ekani — ID va rol tokendan, IP so‘rovdan. To‘liq raqamni berish-bermaslikni va auditni
 * lead-service hal qiladi (`PhoneRevealService`). Faqat karta to‘g‘ridan-to‘g‘ri brauzerga qaytadigan so‘rovda yuboriladi.
 */
export const phoneViewer = (
  userId: string,
  role: Role,
  ip: string | undefined,
): LeadPhoneViewer => ({ userId: String(userId), role, ip: ip || null });
