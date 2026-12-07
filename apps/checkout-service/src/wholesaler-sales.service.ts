import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  LeadOrderStatus,
  WHOLESALER_OPEN_RETURN_STATES,
  WHOLESALER_PRODUCT_RETURNS_LIMIT,
  WHOLESALER_SALES_STATUSES,
  WholesalerOpenReturn,
  WholesalerProductOrdersResult,
  WholesalerProductReturnOrdersResult,
  wholesalerReturnsInput,
  wholesalerSalesInput,
} from '@app/common';
import { leadOrderNumber } from './lead-order-status.service';

/**
 * BE-25 (FE-23 §7): optovik mahsulot kartasi «Sotuv» — davr kogortasi va «Qaytganlar» — qaytish yo‘lidagi buyurtmalar
 * checkout dan.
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

  /**
   * BE-25 (FE-23 §7): mahsulot kartasi «Qaytganlar» — checkout qismi. Shu mahsulotning shu optovikka tegishli qatori bor
   * lid buyurtmalari (qator optovigi, eski qatorda posilka optovigi — upsell bilan aralash buyurtmada boshqa optovik
   * qatori kirmaydi):
   * - ochiq holatlar (`WHOLESALER_RETURN_STAGES` — qoldiq sahifasi «qaytmoqda» bilan bitta qoida): `RETURNING` —
   *   saralanmoqda, `REFUSED` — Elchi’da. Holat bo‘yicha bitta qator: buyurtmalar (yangisi tepada, 50 tagacha), dona —
   *   hamma shu buyurtmalardagi shu mahsulot qatorlari (`sales_order_item.quantity`, qoldiq sahifasi bilan bir son),
   *   `at` — shu holatga eng oldin kirgan buyurtma vaqti (holat jurnalidagi oxirgi qabul qilingan o‘tish; jurnal yo‘q
   *   bo‘lsa — buyurtma yangilangan vaqti);
   * - `graded` — oynada (`since` Toshkent kunidan) saralangan (`RETURNED_GRADED`) buyurtmalar, yangisi tepada, hammasi
   *   (oyna va bitta mahsulot bilan cheklangan; 50 talik chegara inventory da — yaroqli qismi borlar ichidan, aks holda
   *   eng yangi brak buyurtmalar eski «omborga qaytdi» larni siqib chiqarardi), undagi shu mahsulot qatorlari variantlari
   *   bilan (inventory saralash natijasini shu juftlar bilan beradi).
   *   Oldindan `updated_at` bilan cheklanadi — o‘tish bilan bir tranzaksiyada yoziladi, keyin faqat ortadi.
   * Manbasiz eski buyurtma kirmaydi. Qatorlar `idx_checkout_sales_order_item_product` bilan topiladi.
   */
  async productReturns(
    input: unknown,
  ): Promise<WholesalerProductReturnOrdersResult> {
    const { wholesalerId, productId, since } = wholesalerReturnsInput(input);
    const open = WHOLESALER_OPEN_RETURN_STATES.flatMap((s) => [...s.statuses]);
    const rows = (await this.dataSource.query(
      `WITH lines AS (
         SELECT o.id AS order_id, o.status, o.updated_at, i.variant_id, i.quantity
           FROM checkout.sales_order_item i
           JOIN checkout.parcel p ON p.id = i.sales_order_seller_id
           JOIN checkout.sales_order o ON o.id = p.sales_order_id
          WHERE i.product_id = $2::bigint
            AND COALESCE(i.wholesaler_id, p.shop_id) = $1::bigint
            AND o.source IS NOT NULL
            AND (o.status = ANY($4::text[])
                 OR (o.status = $5
                     AND o.updated_at >= ($3::date)::timestamp AT TIME ZONE 'Asia/Tashkent'))
       ), orders AS (
         SELECT order_id, status, updated_at, SUM(quantity)::int AS quantity,
                array_agg(DISTINCT variant_id::text) AS variant_ids
           FROM lines
          GROUP BY order_id, status, updated_at
       ), entered AS (
         SELECT o.*,
                COALESCE((SELECT h.created_at FROM checkout.order_status_history h
                           WHERE h.order_id = o.order_id AND h.accepted AND h.to_status = o.status
                           ORDER BY h.id DESC LIMIT 1), o.updated_at) AS entered_at
           FROM orders o
       )
       SELECT order_id::text AS "orderId", status, quantity, variant_ids AS "variantIds",
              entered_at AS "enteredAt"
         FROM entered
        WHERE status <> $5
           OR entered_at >= ($3::date)::timestamp AT TIME ZONE 'Asia/Tashkent'
        ORDER BY entered_at DESC, order_id DESC`,
      [wholesalerId, productId, since, open, LeadOrderStatus.RETURNED_GRADED],
    )) as Array<{
      orderId: string;
      status: LeadOrderStatus;
      quantity: number;
      variantIds: string[];
      enteredAt: Date;
    }>;
    const groups: WholesalerOpenReturn[] = [];
    for (const { state, statuses } of WHOLESALER_OPEN_RETURN_STATES) {
      const own = rows.filter((row) =>
        (statuses as readonly LeadOrderStatus[]).includes(row.status),
      );
      if (!own.length) continue;
      groups.push({
        state,
        orders: own
          .slice(0, WHOLESALER_PRODUCT_RETURNS_LIMIT)
          .map((row) => leadOrderNumber(row.orderId)),
        // qatorlar yangisi tepada — eng oldin kirgani oxirida
        at: new Date(
          Math.min(...own.map((row) => new Date(row.enteredAt).getTime())),
        ).toISOString(),
        quantity: own.reduce((sum, row) => sum + Number(row.quantity), 0),
      });
    }
    return {
      open: groups,
      graded: rows
        .filter((row) => row.status === LeadOrderStatus.RETURNED_GRADED)
        .map((row) => ({
          orderId: row.orderId,
          orderNumber: leadOrderNumber(row.orderId),
          variantIds: row.variantIds.map(String).sort(),
        })),
    };
  }
}
