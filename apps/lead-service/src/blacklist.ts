import { EntityManager } from 'typeorm';

/**
 * Qora ro‘yxat hisobi (TZ 7, BE-12): raqamning rad etilgan asosiy lidlari (dublikat va o‘chirilgan emas). BE-64: admin
 * qo‘lda chiqargan paytdagi lidlar (`blacklist_release.lead_ids`) sanalmaydi — keyingi rad etishlar yana sanaladi.
 * Shu shart hamma joyda bitta: lid qabuli, sayt buyurtmasi (SMS tanlovi), lid kartasi, admin ro‘yxati.
 * BE-127: saqlash muddati o‘tib niqoblangan lid (raqami `*…`) ham sanalmaydi — yangi arizada u raqamga mos kelmaydi,
 * ro‘yxatda esa kuchsiz yozuv bo‘lib turmasin.
 */
export const COUNTED_REJECTION_SQL = `l.status = 'REJECTED' AND l.merged_into_id IS NULL AND NOT l.is_deleted
  AND l.phone_e164 NOT LIKE '*%'
  AND NOT EXISTS (
    SELECT 1 FROM lead.blacklist_release r
     WHERE r.phone_e164 = l.phone_e164 AND l.id = ANY (r.lead_ids)
  )`;

/**
 * Hisobdagi rad etilgan lidlar (`l`) va necha marta rad etgani. BE-141: bog‘langan lidlar — bitta mijoz; ikki sotuvchi
 * arizasini bitta suhbatda rad etish ikki marta sanalib, raqamni qora ro‘yxatga tushirmaydi [taklif]. Guruhda har
 * sotuvchining nechanchi radi ekani (`refusal`) sanaladi: bir sotuvchidan uch marta rad etgan — uch marta. Oynadagi
 * `phone_e164` — raqam bo‘yicha filtr indeksdan ishlashi uchun (guruh baribir bitta raqamda).
 */
export const COUNTED_REJECTIONS_SQL = `(
  SELECT l.id, l.phone_e164, COALESCE(l.link_group_id, l.id) AS customer_lead,
         CASE WHEN l.link_group_id IS NULL THEN 1
              ELSE row_number() OVER (PARTITION BY l.phone_e164, l.link_group_id, l.affiliate_id ORDER BY l.id) END AS refusal
    FROM lead.lead l WHERE ${COUNTED_REJECTION_SQL})`;
export const REJECTION_COUNT_SQL = `count(DISTINCT (l.customer_lead, l.refusal))::int`;

/** Raqamning hisobdagi rad etishlari soni. */
export async function countRejections(
  manager: EntityManager,
  phone: string,
): Promise<number> {
  const [row] = (await manager.query(
    `SELECT ${REJECTION_COUNT_SQL} AS n FROM ${COUNTED_REJECTIONS_SQL} l WHERE l.phone_e164 = $1`,
    [phone],
  )) as Array<{ n: number }>;
  return Number(row?.n ?? 0);
}
