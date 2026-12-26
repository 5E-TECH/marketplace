import { DataSource } from 'typeorm';

/** Bitta mijozga reklama SMS chegarasi: 2 ta «oyiga» (ega qarori 2026-12-23). */
export const MARKETING_SMS_MONTHLY_MAX = 2;
/**
 * «Oy» — oxirgi 31×24 soat, kalendar oyi emas [taklif]: 31-yanvarda 2 ta va 1-fevralda yana 2 ta SMS ketmasin; istalgan
 * kalendar oyida ham 2 tadan oshmaydi.
 */
export const MARKETING_SMS_WINDOW_DAYS = 31;
const WINDOW_MS = MARKETING_SMS_WINDOW_DAYS * 24 * 60 * 60 * 1000;

export const monthlyWindowStart = (now: Date): Date =>
  new Date(now.getTime() - WINDOW_MS);

/**
 * Chegarada joy egallagan SMS: band qilingan, yuborilgan yoki natijasi noma’lum (provayderga yetgan bo‘lishi mumkin —
 * mijoz foydasiga sanaladi). `SKIPPED` — mijozga ketmagani aniq, sanalmaydi. $n — `monthlyWindowStart`.
 */
export const countedSms = (alias: string, windowParam: string): string =>
  `${alias}.status IN ('QUEUED', 'SENT', 'FAILED') AND COALESCE(${alias}.sent_at, ${alias}.queued_at) > ${windowParam}`;

export interface SegmentFilter {
  /** Kategoriya mahsulotlari; null — kategoriya sharti yo‘q. */
  productIds: string[] | null;
  purchasedFrom: string | null;
  purchasedTo: string | null;
}

/**
 * Segmentdagi mijozlar telefonlari: har mijozning OXIRGI yetkazilgan xaridi shartga mos. Qaytarish so‘ralgan yoki
 * qaytgan buyurtma xarid hisoblanmaydi [taklif]. BE-127 niqoblagan lid (`*…`) kirmaydi.
 */
export async function segmentPhones(
  db: DataSource,
  filter: SegmentFilter,
): Promise<string[]> {
  const rows = (await db.query(
    `SELECT p.phone FROM (
       SELECT DISTINCT ON (l.phone_e164) l.phone_e164 AS phone, l.id, l.product_id, l.delivered_at
         FROM lead.lead l
        WHERE l.delivered_at IS NOT NULL AND NOT l.is_deleted AND l.phone_e164 LIKE '+998%'
          AND l.order_status NOT IN ('RETURN_REQUESTED', 'RETURNING', 'RETURNED_GRADED')
        ORDER BY l.phone_e164, l.delivered_at DESC, l.id DESC) p
      WHERE ($1::date IS NULL OR p.delivered_at >= $1::date::timestamp AT TIME ZONE 'Asia/Tashkent')
        AND ($2::date IS NULL OR p.delivered_at < ($2::date + 1)::timestamp AT TIME ZONE 'Asia/Tashkent')
        AND ($3::bigint[] IS NULL OR p.product_id = ANY($3)
             OR EXISTS (SELECT 1 FROM lead.lead_item i WHERE i.lead_id = p.id AND i.product_id = ANY($3)))
      ORDER BY p.phone`,
    [filter.purchasedFrom, filter.purchasedTo, filter.productIds],
  )) as Array<{ phone: string }>;
  return rows.map((row) => row.phone);
}
