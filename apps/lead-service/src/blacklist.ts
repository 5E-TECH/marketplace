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
 * BE-141: necha marta rad etgani (`l` — `COUNTED_REJECTION_SQL` qatorlari). Bog‘langan lidlar — bitta mijozga bitta taklif:
 * ikki sotuvchi arizasini bitta suhbatda rad etish ikki marta sanalib, raqamni qora ro‘yxatga tushirmaydi [taklif].
 */
export const REJECTION_COUNT_SQL = `count(DISTINCT COALESCE(l.link_group_id, l.id))::int`;

/** Raqamning hisobdagi rad etishlari soni. */
export async function countRejections(
  manager: EntityManager,
  phone: string,
): Promise<number> {
  const [row] = (await manager.query(
    `SELECT ${REJECTION_COUNT_SQL} AS n FROM lead.lead l WHERE l.phone_e164 = $1 AND ${COUNTED_REJECTION_SQL}`,
    [phone],
  )) as Array<{ n: number }>;
  return Number(row?.n ?? 0);
}
