import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  LeadRejectReason,
  LeadStatus,
  WholesalerRejectReasonsResult,
  wholesalerRejectReasonsInput,
} from '@app/common';

/**
 * BE-99 (TZ 6.9 OPT-5): optovik tahlili — operator rad sabablari. Davrda (Toshkent kunlari, ikkalasi ham kiradi;
 * lid kelgan vaqt — S1/S3 hisobotidagi «Rad sabablari» bilan bir qoida) kelgan, hozir «Rad etildi» holatidagi asosiy
 * lidlar (dublikatga qo‘shilgan va o‘chirilgan kirmaydi; qayta ochilgan lid — endi rad emas), lidning mahsuloti
 * bo‘yicha. Mahsulotlar — gateway tekshirgan optovik mahsulotlari (lid servisi egani bilmaydi). Faqat son: mijoz
 * ma’lumoti o‘qilmaydi. `idx_lead_lead_rejected_product` qisman indeksi bilan.
 */
@Injectable()
export class WholesalerAnalyticsService {
  constructor(private readonly db: DataSource) {}

  async rejectReasons(input: unknown): Promise<WholesalerRejectReasonsResult> {
    const { productIds, from, to } = wholesalerRejectReasonsInput(input);
    const rows = (await this.db.query(
      `SELECT l.reject_reason AS reason, count(*)::int AS n
         FROM lead.lead l
        WHERE l.product_id = ANY($1::bigint[])
          AND l.status = '${LeadStatus.REJECTED}' AND l.merged_into_id IS NULL AND NOT l.is_deleted
          AND l.created_at >= ($2::date)::timestamp AT TIME ZONE 'Asia/Tashkent'
          AND l.created_at < ($3::date + 1)::timestamp AT TIME ZONE 'Asia/Tashkent'
        GROUP BY 1`,
      [productIds, from, to],
    )) as Array<{ reason: string | null; n: number }>;
    const counts = new Map(rows.map((row) => [row.reason, Number(row.n)]));
    return {
      reasons: Object.values(LeadRejectReason).map((reason) => ({
        reason,
        count: counts.get(reason) ?? 0,
      })),
    };
  }
}
