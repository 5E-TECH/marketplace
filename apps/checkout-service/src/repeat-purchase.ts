import type { EntityManager } from 'typeorm';
import type { CatalogOrderSnapshot, OrderRepeatPurchase } from '@app/common';

/**
 * BE-110 (TZ 6.11 SAYT-5): takroriy xarid.
 *
 * «Takroriy» deb belgilash nuqtasi [taklif] — checkout, liddan buyurtma yaratilayotganda (`lead.confirmed`): manba
 * asosiy sayt (SITE) va shu telefonning birinchi yetkazilgan lid buyurtmasi sotuvchi orqali (LANDING/API, `affiliate_id`
 * bor) bo‘lsa. Narx katalogda «takroriy» rejimda hisoblanadi (`catalog.order.snapshot*`, `repeat: true`); taklif
 * bo‘lmasa (ulush 0 — sukut, qizil holat, arzon emas) buyurtma odatiy narxda — eski xatti-harakat.
 */
export interface RepeatSeller {
  affiliateId: string;
  firstOrderId: string;
}

/**
 * Asl sotuvchi ulushi birinchi yetkazilgan xariddan shuncha oy davomida (ega qarori 2026-12-23, BE-109). Kalendar oyi,
 * Toshkent vaqti; o‘sha kunning o‘sha soatidan — odatiy narx va ulushsiz.
 */
export const REPEAT_SHARE_MONTHS = 12;

/**
 * Asl sotuvchi [taklif]: shu telefonning birinchi yetkazilgan (DELIVERED ga qabul qilingan o‘tish) lid buyurtmasi
 * sotuvchisi. Birinchi yetkazilgani asosiy saytdan (sotuvchisiz) bo‘lsa — takroriy emas (olib kelgan sotuvchi yo‘q).
 * Keyin qaytarilgan bo‘lsa ham «birinchi yetkazilgan» hisoblanadi [taklif — hujjatda].
 * `at` — yangi buyurtma tasdiqlangan vaqt: birinchi yetkazilganidan `REPEAT_SHARE_MONTHS` oy o‘tgan bo‘lsa — null.
 */
export async function findRepeatSeller(
  manager: EntityManager,
  phone: string | null | undefined,
  at: Date,
): Promise<RepeatSeller | null> {
  if (!phone) return null;
  const [first] = (await manager.query(
    `SELECT o.id::text AS "orderId", o.affiliate_id::text AS "affiliateId",
            (d.created_at AT TIME ZONE 'Asia/Tashkent') + make_interval(months => $3)
              > $2::timestamptz AT TIME ZONE 'Asia/Tashkent' AS active
       FROM checkout.sales_order o
       JOIN LATERAL (
         SELECT h.created_at, h.id FROM checkout.order_status_history h
          WHERE h.order_id = o.id AND h.to_status = 'DELIVERED' AND h.accepted
          ORDER BY h.id LIMIT 1) d ON TRUE
      WHERE o.customer_phone = $1 AND o.lead_id IS NOT NULL
      ORDER BY d.created_at, d.id
      LIMIT 1`,
    [phone, at, REPEAT_SHARE_MONTHS],
  )) as Array<{
    orderId: string;
    affiliateId: string | null;
    active: boolean;
  }>;
  if (!first?.affiliateId || !first.active) return null;
  return { affiliateId: first.affiliateId, firstOrderId: first.orderId };
}

/**
 * Katalog takroriy narx taklifini buyurtma qatoriga qo‘llaydi: sotuv va tasdiqlangan narx — takroriy narx (ustama
 * yo‘q), sotuvchi haqi — asl sotuvchi ulushi, platforma xizmati — takroriy narxdagi qoldiq. Qo‘shimcha tovar (BE-45)
 * qatori o‘zgarmaydi; taklifsiz qator odatiy narxda, haqi platformaga (aralash buyurtma). Natija — qo‘llangan foiz (hech biri qo‘llanmasa null).
 */
export function applyRepeatQuotes<
  L extends { salePrice: number; upsell: boolean },
>(lines: L[], snapshots: Array<CatalogOrderSnapshot | null>): number | null {
  let percent: number | null = null;
  const applied = new Set<number>();
  snapshots.forEach((snapshot, index) => {
    const quote = snapshot?.repeat;
    const line = lines[index];
    if (!quote || !line || line.upsell || snapshot.approvedPrice == null)
      return;
    // Sayt narxi — tasdiqlangan narx; undan past bo‘lsa odatiy tekshiruv (`priceProblem`) hal qiladi
    if (line.salePrice < snapshot.approvedPrice) return;
    lines[index] = { ...line, salePrice: quote.price };
    snapshots[index] = {
      ...snapshot,
      approvedPrice: quote.price,
      affiliateFee: quote.share,
      platformService: quote.platformService,
    };
    percent = quote.sharePercent;
    applied.add(index);
  });
  // Aralash buyurtma: takroriy taklifsiz qator (qizil, arzon emas) — odatiy narxda, lekin haq asl sotuvchiga emas:
  // asosiy saytdagidek platformada (moliya `repeat` li buyurtmada AFFILIATE ga qatordagi haqni yozadi)
  if (percent !== null)
    snapshots.forEach((snapshot, index) => {
      if (!snapshot || applied.has(index) || lines[index]?.upsell) return;
      snapshots[index] = {
        ...snapshot,
        affiliateFee: 0,
        platformService: snapshot.platformService + snapshot.affiliateFee,
      };
    });
  return percent;
}

/** Buyurtma yaratish tranzaksiyasida: takroriy xarid belgisi. */
export async function recordRepeatPurchase(
  manager: EntityManager,
  orderId: string,
  repeat: OrderRepeatPurchase,
): Promise<void> {
  await manager.query(
    `INSERT INTO checkout.order_repeat_purchase (order_id, affiliate_id, first_order_id, share_percent)
     VALUES ($1, $2, $3, $4)`,
    [orderId, repeat.affiliateId, repeat.firstOrderId, repeat.sharePercent],
  );
}

/** `order.status.changed` uchun: takroriy xarid belgisi yoki null. */
export async function repeatPurchaseOf(
  manager: EntityManager,
  orderId: string,
): Promise<OrderRepeatPurchase | null> {
  const [row] = (await manager.query(
    `SELECT affiliate_id::text AS "affiliateId", first_order_id::text AS "firstOrderId",
            share_percent::float8 AS "sharePercent"
       FROM checkout.order_repeat_purchase WHERE order_id = $1`,
    [orderId],
  )) as Array<{
    affiliateId: string;
    firstOrderId: string;
    sharePercent: number;
  }>;
  return row
    ? {
        affiliateId: row.affiliateId,
        firstOrderId: row.firstOrderId,
        sharePercent: Number(row.sharePercent),
      }
    : null;
}
