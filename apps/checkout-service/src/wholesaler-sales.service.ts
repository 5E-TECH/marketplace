import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  LeadOrderStatus,
  WHOLESALER_SALES_STATUSES,
  wholesalerSalesInput,
  WholesalerProductOrdersResult,
} from '@app/common';

/**
 * BE-25 (FE-23 §7): optovik mahsulot kartasi «Sotuv» — davr kogortasi checkout dan.
 */
@Injectable()
export class WholesalerSalesService {
  constructor(private readonly dataSource: DataSource) {}

  /**
   * Davrda (Toshkent kunlari, ikkalasi ham kiradi) tasdiqlangan lid buyurtmalari — buyurtma liddan yaratilgan vaqt
   * (`sales_order.created_at`, admin buyurtmalar ro‘yxati sanasi bilan bir xil) — shu mahsulotning shu optovikka tegishli
   * qatori bor bo‘lsa. Qator optovigi — `sales_order_item.wholesaler_id` (upsell bilan aralash buyurtmada har tovar o‘z
   * optovigi), eski qatorda — posilka optovigi; boshqa optovik qatori buyurtmani bu optovik kogortasiga kiritmaydi. Bir
   * buyurtma bir marta (mahsulot ikki qatorda bo‘lsa ham). Natija — hozirgi holat bo‘yicha (`WHOLESALER_SALES_STATUSES`):
   * qaytish yo‘lidagi buyurtma holat jurnalida qabul qilingan `REFUSED` bo‘lsa — rad, aks holda mijoz yetkazilgandan
   * keyin qaytargan — yetkazilgan. Manbasiz eski buyurtma kirmaydi. Qatorlar `idx_checkout_sales_order_item_product`
   * bilan topiladi.
   */
  async productOrders(input: unknown): Promise<WholesalerProductOrdersResult> {
    const { wholesalerId, productId, from, to } = wholesalerSalesInput(input);
    const s = WHOLESALER_SALES_STATUSES;
    const [row] = (await this.dataSource.query(
      `WITH cohort AS (
         SELECT DISTINCT o.id, o.status
           FROM checkout.sales_order_item i
           JOIN checkout.parcel p ON p.id = i.sales_order_seller_id
           JOIN checkout.sales_order o ON o.id = p.sales_order_id
          WHERE i.product_id = $2::bigint
            AND COALESCE(i.wholesaler_id, p.shop_id) = $1::bigint
            AND o.source IS NOT NULL
            AND o.created_at >= ($3::date)::timestamp AT TIME ZONE 'Asia/Tashkent'
            AND o.created_at < ($4::date + 1)::timestamp AT TIME ZONE 'Asia/Tashkent'
       ), outcome AS MATERIALIZED (
         -- bir marta: jurnal faqat qaytish yo‘lidagi buyurtmaga o‘qiladi
         SELECT c.status,
                c.status = ANY($7::text[]) AND EXISTS (
                  SELECT 1 FROM checkout.order_status_history h
                   WHERE h.order_id = c.id AND h.accepted AND h.to_status = $11
                ) AS "refusedReturn"
           FROM cohort c
       )
       SELECT COUNT(*)::int AS orders,
              COUNT(*) FILTER (WHERE status = ANY($5::text[])
                                  OR (status = ANY($7::text[]) AND NOT "refusedReturn"))::int AS delivered,
              COUNT(*) FILTER (WHERE status = ANY($6::text[])
                                  OR (status = ANY($7::text[]) AND "refusedReturn"))::int AS refused,
              COUNT(*) FILTER (WHERE status = ANY($8::text[]))::int AS warehouse,
              COUNT(*) FILTER (WHERE status = ANY($9::text[]))::int AS transit,
              COUNT(*) FILTER (WHERE status = ANY($10::text[]))::int AS cancelled
         FROM outcome`,
      [
        wholesalerId,
        productId,
        from,
        to,
        s.DELIVERED,
        s.REFUSED,
        s.RETURN_PATH,
        s.WAREHOUSE,
        s.TRANSIT,
        s.CANCELLED,
        LeadOrderStatus.REFUSED,
      ],
    )) as Array<{
      orders: number;
      delivered: number;
      refused: number;
      warehouse: number;
      transit: number;
      cancelled: number;
    }>;
    return {
      orders: Number(row?.orders ?? 0),
      delivered: Number(row?.delivered ?? 0),
      refused: Number(row?.refused ?? 0),
      inProgress: {
        warehouse: Number(row?.warehouse ?? 0),
        transit: Number(row?.transit ?? 0),
      },
      cancelled: Number(row?.cancelled ?? 0),
    };
  }
}
