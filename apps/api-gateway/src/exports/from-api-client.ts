import type { Request } from 'express';

/**
 * Cookie bilan kelgan GET ni boshqa sayt ham (`<img>`, havola) yubora oladi — global guard GET da CSRF sarlavhasini
 * so‘ramaydi. Fayl quradigan va auditga yoziladigan GET eksportlar faqat API mijozidan: `Authorization` yoki frontend
 * httpClient yuboradigan `X-Requested-With: XMLHttpRequest` (boshqa sayt uni preflight siz qo‘ya olmaydi).
 * FE-19 sverka eksportidan (admin-reconciliation.controller.ts) ko‘chirildi — BE-79 hisobot eksportlari ham shu qoida.
 */
export function fromApiClient(req: Request): boolean {
  const requestedWith = req.headers?.['x-requested-with'];
  return (
    !!req.headers?.authorization ||
    String(requestedWith ?? '').toLowerCase() === 'xmlhttprequest'
  );
}

export const API_CLIENT_ONLY_MESSAGE =
  'Eksport faqat panel orqali: X-Requested-With sarlavhasi kerak';
