import { Controller, Injectable, UseFilters } from '@nestjs/common';
import { MessagePattern, Payload } from '@nestjs/microservices';
import { DataSource } from 'typeorm';
import {
  ELCHI_CHECK_RPC,
  ElchiCheckParcelsResult,
  LeadOrderStatus,
  moneyFromDb,
  productLabel,
  RpcHttpExceptionFilter,
} from '@app/common';
import { leadOrderNumber } from './lead-order-status.service';

/**
 * Hali yopilmagan (Elchi’da harakatda, pul yoki qaytgan posilka kutilayotgan) holatlar — har kuni tekshiriladi.
 * Rad etilgan posilka Elchi bozorga qaytargunicha Elchi’da (BE-21 `returned` → RETURNING).
 */
export const ELCHI_CHECK_OPEN_STATUSES: LeadOrderStatus[] = [
  LeadOrderStatus.HANDED_TO_ELCHI,
  LeadOrderStatus.IN_TRANSIT,
  LeadOrderStatus.DELIVERED,
  LeadOrderStatus.RETURN_REQUESTED,
  LeadOrderStatus.REFUSED,
  LeadOrderStatus.RETURNING,
];

/** Yopilgan buyurtma shuncha kun tekshiruvda qoladi (Elchi keyin o‘zgartirsa ko‘rinadi) [taklif]. */
export const ELCHI_CHECK_RECENT_DAYS = 14;
/** Bir tekshiruvdagi posilkalar chegarasi [taklif] — oshsa `truncated`, qolganlari keyingi kunlarda. */
export const ELCHI_CHECK_MAX_PARCELS = 5_000;
const MAX_BIGINT = BigInt('9223372036854775807');

/**
 * BE-46 (TC3, ega 2026-11-24 «Avtomatik so‘rov»): moliyaning kunlik Elchi tekshiruvi uchun posilkalar — Elchi’ga
 * topshirilgan lid buyurtmalari: ochiq holatdagilar hammasi, yopilganlari oxirgi 14 kun ichida o‘zgargan bo‘lsa.
 * Eng eski topshirilgani birinchi (chegara oshsa yangilari keyingi kunga qoladi, eskisi doim tekshiriladi).
 * `orderIds` — faqat shu buyurtmalar (moliya farq chiqqanlarini Elchi javobidan keyin qayta o‘qiydi: tekshiruv
 * davomida kelgan xabar soxta farq bermasin); oyna sharti bu holda qo‘llanmaydi.
 * FE-19 §5: `productName` — buyurtmaning birinchi tovari (`sales_order_item.id` tartibida, buyurtmaning hamma
 * posilkalari bo‘yicha) va qolgan qatorlar soni « +N» (`productLabel`, moliyadagi `order_fact` bilan bir qoida).
 */
@Injectable()
export class ElchiCheckParcelsService {
  constructor(private readonly dataSource: DataSource) {}

  async parcels(input?: {
    limit?: number;
    orderIds?: unknown;
  }): Promise<ElchiCheckParcelsResult> {
    const limit = Math.min(
      ELCHI_CHECK_MAX_PARCELS,
      Math.max(1, Math.trunc(Number(input?.limit) || ELCHI_CHECK_MAX_PARCELS)),
    );
    const orderIds = Array.isArray(input?.orderIds)
      ? [
          ...new Set(
            input.orderIds
              .map((id) => String(id ?? ''))
              .filter(
                (id) => /^[1-9]\d{0,18}$/.test(id) && BigInt(id) <= MAX_BIGINT,
              ),
          ),
        ].slice(0, ELCHI_CHECK_MAX_PARCELS)
      : null;
    if (orderIds && !orderIds.length) return { parcels: [], truncated: false };
    // F6 (FE-19 review): avval posilkalar tanlanadi va chegaralanadi (ORDER BY … LIMIT), tovar nomi (LATERAL)
    // faqat qaytadigan qatorlarga qo‘shiladi — hamma nomzod posilkaga emas; tartib tashqarida takrorlanadi
    const rows = (await this.dataSource.query(
      `SELECT c."orderId", c."shipmentId", c.status, c."codAmount",
              li.product_name AS "productName", li.lines
         FROM (SELECT o.id AS order_id, p.handed_over_at, o.id::text AS "orderId",
                      p.elchi_shipment_id::text AS "shipmentId", o.status,
                      COALESCE(p.cod_amount, o.cod_amount, 0)::text AS "codAmount"
                 FROM checkout.sales_order o
                 JOIN checkout.parcel p ON p.sales_order_id = o.id
                WHERE o.source IS NOT NULL
                  AND p.elchi_shipment_id IS NOT NULL
                  AND p.handed_over_at IS NOT NULL
                  AND ($4::bigint[] IS NOT NULL
                       OR o.status = ANY($1::text[]) OR o.updated_at >= now() - make_interval(days => $2))
                  AND ($4::bigint[] IS NULL OR o.id = ANY($4::bigint[]))
                ORDER BY p.handed_over_at, o.id
                LIMIT $3) c
         LEFT JOIN LATERAL (
           SELECT i.product_name, COUNT(*) OVER ()::int AS lines
             FROM checkout.sales_order_item i JOIN checkout.parcel x ON x.id = i.sales_order_seller_id
            WHERE x.sales_order_id = c.order_id ORDER BY i.id LIMIT 1) li ON true
        ORDER BY c.handed_over_at, c.order_id`,
      [ELCHI_CHECK_OPEN_STATUSES, ELCHI_CHECK_RECENT_DAYS, limit + 1, orderIds],
    )) as Array<{
      orderId: string;
      shipmentId: string;
      status: LeadOrderStatus;
      codAmount: string;
      productName: string | null;
      lines: number | null;
    }>;
    return {
      parcels: rows.slice(0, limit).map((row) => ({
        orderId: row.orderId,
        orderNumber: leadOrderNumber(row.orderId),
        shipmentId: row.shipmentId,
        status: row.status,
        codAmount: moneyFromDb(row.codAmount),
        productName: productLabel(row.productName, row.lines ?? 0),
      })),
      truncated: rows.length > limit,
    };
  }
}

@Controller()
@UseFilters(RpcHttpExceptionFilter)
export class ElchiCheckController {
  constructor(private readonly service: ElchiCheckParcelsService) {}

  @MessagePattern({ cmd: ELCHI_CHECK_RPC.PARCELS })
  parcels(@Payload() input: { limit?: number; orderIds?: string[] }) {
    return this.service.parcels(input ?? {});
  }
}
