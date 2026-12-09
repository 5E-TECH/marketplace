import { HttpException, ServiceUnavailableException } from '@nestjs/common';
import { ErrorCode } from '@app/common';

/** F4: davr bo‘yicha sverka o‘qishi (kunlar, kutilayotgan kunlar) moliyada umumiy muddatdan (8 s) oshdi. */
export const RECONCILIATION_TIMEOUT_MESSAGE =
  'Sverka so‘rovi juda uzoq davom etdi — davrni qisqartirib qayta urinib ko‘ring';

/** FE-19 tekshiruvi: davri yo‘q o‘qishlar (bitta kun posilkalari, qidiruv, kechikkanlar, eksport) — qisqartiradigan davr yo‘q. */
export const RECONCILIATION_TIMEOUT_RETRY_MESSAGE =
  'Sverka so‘rovi juda uzoq davom etdi — birozdan so‘ng qayta urinib ko‘ring';

/** FE-22 platforma ko‘rsatkichlari: moliya qismi o‘sha 8 s muddat bilan o‘qiladi. */
export const METRICS_TIMEOUT_MESSAGE =
  'Hisobot so‘rovi juda uzoq davom etdi — davrni qisqartirib qayta urinib ko‘ring';

/**
 * F4: moliya o‘qish muddati tugagani (503, `errorCode` RECONCILIATION_TIMEOUT). `sendRpc` 5xx matnini «Ichki xato»
 * ga almashtiradi, lekin `errorCode` ni saqlaydi — shu bo‘yicha aniqlanadi.
 */
export function isReconciliationTimeout(error: unknown): boolean {
  if (!(error instanceof HttpException)) return false;
  const response = error.getResponse();
  return (
    typeof response === 'object' &&
    response !== null &&
    (response as { errorCode?: unknown }).errorCode ===
      ErrorCode.RECONCILIATION_TIMEOUT
  );
}

/**
 * `sendRpc(...).catch(onReconciliationTimeout(matn))`: muddat tugagan bo‘lsa — 503 foydalanuvchiga tushunarli matn
 * bilan (`errorCode` RECONCILIATION_TIMEOUT qoladi), boshqa xatolar o‘zgarishsiz.
 */
export function onReconciliationTimeout(
  message: string,
): (error: unknown) => never {
  return (error: unknown) => {
    if (isReconciliationTimeout(error))
      throw new ServiceUnavailableException({
        message,
        errorCode: ErrorCode.RECONCILIATION_TIMEOUT,
      });
    throw error;
  };
}
