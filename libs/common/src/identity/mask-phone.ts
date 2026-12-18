/**
 * Telefonni niqoblash (BE-55): faqat oxirgi 4 raqam — `****2233`. Admin ro‘yxatlari to‘liq raqamni ko‘rsatmaydi.
 * Bo‘sh yoki yo‘q raqam — null (lead-card.service.ts dagi nusxa bilan bir xil format).
 */
export function maskPhone(phone: string | null | undefined): string | null {
  if (typeof phone !== 'string' || phone.length === 0) return null;
  return `****${phone.slice(-4)}`;
}
