import { ConfigService } from '@nestjs/config';

/**
 * Mijoz qaytarish muddati (EQ-10) — checkout’da yagona manba. Qaytarish so‘rovi (BE-44: shu muddat ichida) va buyurtmani
 * «Yopildi» ga o‘tkazish (BE-69: muddat tugagach) shu qiymat va shu ta’rifdan foydalanadi — ikkalasi bir lahzada
 * almashinadi: muddat ichida qaytarish mumkin, tugagach — buyurtma yopiladi.
 */
export const DEFAULT_RETURN_WINDOW_DAYS = 10;
const DAY_MS = 24 * 60 * 60 * 1000;

/** `RETURN_WINDOW_DAYS` (env, 1–365, sukut 10 — `env.validation.ts`). */
export function returnWindowDays(config: ConfigService): number {
  return Number(config.get('RETURN_WINDOW_DAYS') ?? DEFAULT_RETURN_WINDOW_DAYS);
}

/**
 * Muddat boshlanishi — lid buyurtmasining birinchi yetkazilishi (holat jurnalidagi qabul qilingan `DELIVERED`). Rad
 * etilgan qaytarish so‘rovidan «Yetkazildi» ga qaytish muddatni yangilamaydi. `orderId` — SQL ifodasi (parametr yoki
 * ustun), natija — skalyar `timestamptz` (yo‘q bo‘lsa NULL).
 */
export function firstDeliveredAtSql(orderId: string): string {
  return `(SELECT min(h.created_at) FROM checkout.order_status_history h
            WHERE h.order_id = ${orderId} AND h.to_status = 'DELIVERED' AND h.accepted = TRUE
              AND h.from_status IS DISTINCT FROM 'RETURN_REQUESTED')`;
}

/** Muddat tugagan lahza: yetkazilgandan aynan `days × 24` soat o‘tgach (SQL dagi `make_interval(hours => 24 * days)`). */
export function returnWindowEnd(deliveredAt: Date, days: number): Date {
  return new Date(new Date(deliveredAt).getTime() + days * DAY_MS);
}

/** Muddat o‘tganmi: `now` tugash lahzasidan keyin (aynan shu lahzada hali muddat ichida). */
export function isReturnWindowOver(
  deliveredAt: Date,
  days: number,
  now: Date,
): boolean {
  return now.getTime() > returnWindowEnd(deliveredAt, days).getTime();
}
