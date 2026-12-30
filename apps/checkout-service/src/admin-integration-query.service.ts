import { Injectable } from '@nestjs/common';
import {
  AdminShipmentState,
  AdminShipmentsQueryDto,
  AdminWebhooksQueryDto,
  moneyFromDb,
} from '@app/common';
import { DataSource } from 'typeorm';

const SHIPMENT_STATE_CONDITIONS: Record<AdminShipmentState, string[]> = {
  all: [],
  created: ['s.elchi_shipment_id IS NOT NULL'],
  missing: [
    's.elchi_shipment_id IS NULL',
    "s.status NOT IN ('CANCELLED','RETURNED','DELIVERED')",
    "o.status NOT IN ('DRAFT','PENDING_PAYMENT','CANCELLED','REFUNDED')",
  ],
};

@Injectable()
export class AdminIntegrationQueryService {
  constructor(private readonly dataSource: DataSource) {}

  /**
   * C6.7 — Elchi posilkalari VA Elchi'ga topshirilmay qolgan buyurtmalar.
   *
   * Avval `elchi_shipment_id IS NOT NULL` qattiq yozilgan edi, ya'ni admin
   * aynan "qotib qolgan" buyurtmani — tasdiqlangan, lekin posilkasi hech
   * qachon yaratilmaganini — ko'ra olmasdi. `shipmentState=missing` shularni
   * beradi; DRAFT/to'lanmagan buyurtmalar va yakunlangan sub-buyurtmalar
   * unga kirmaydi (ular topshirilishi kutilmaydi).
   */
  async shipments(query: AdminShipmentsQueryDto) {
    const params: unknown[] = [];
    // `all` shartsiz — ro'yxat bo'sh bo'lishi mumkin, shuning uchun TRUE bilan
    // boshlanadi (aks holda filtrsiz so'rov `WHERE ORDER BY` bo'lib yiqilardi).
    const where = [
      'TRUE',
      ...SHIPMENT_STATE_CONDITIONS[query.shipmentState ?? 'all'],
    ];
    this.add(where, params, 's.shop_id', query.shopId);
    this.add(where, params, 's.status', query.status);
    this.add(where, params, 's.elchi_shipment_id', query.shipmentId);
    this.add(where, params, 's.created_at', query.dateFrom, '>=');
    this.add(where, params, 's.created_at', query.dateTo, '<=');
    const condition = `WHERE ${where.join(' AND ')}`;
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const offset = (page - 1) * limit;
    const listParams = [...params, limit, offset];
    const rows = await this.dataSource.query(
      `SELECT s.id::text,
              s.sales_order_id::text AS "salesOrderId",
              s.shop_id::text AS "shopId",
              s.elchi_market_id::text AS "elchiMarketId",
              s.elchi_shipment_id::text AS "shipmentId",
              s.parcel_seq AS "parcelSeq",
              s.tracking_url AS "trackingUrl",
              s.status,
              s.subtotal,
              s.delivery_fee AS "deliveryFee",
              s.cod_amount AS "codAmount",
              o.status AS "orderStatus",
              o.payment_method AS "paymentMethod",
              o.buyer_name AS "buyerName",
              o.delivery_address AS "deliveryAddress",
              o.where_deliver AS "whereDeliver",
              s.created_at AS "createdAt",
              s.updated_at AS "updatedAt"
         FROM checkout.parcel s
         JOIN checkout.sales_order o ON o.id=s.sales_order_id
         ${condition}
        ORDER BY s.created_at DESC,s.id DESC
        LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      listParams,
    );
    const [count] = await this.dataSource.query(
      `SELECT count(*)::int AS total
         FROM checkout.parcel s
         JOIN checkout.sales_order o ON o.id=s.sales_order_id
         ${condition}`,
      params,
    );
    const items = (rows as Array<Record<string, unknown>>).map((row) => ({
      ...row,
      subtotal: moneyFromDb(row.subtotal as string),
      deliveryFee: moneyFromDb(row.deliveryFee as string),
      codAmount: moneyFromDb(row.codAmount as string),
    }));
    return this.page(items, Number(count?.total ?? 0), page, limit);
  }

  /**
   * Webhook jurnali. BE-142 (FE-37 §2.2, §2.3): takroriy hodisalar ham (`result=DUPLICATE`, `duplicateOf` — asl yozuv
   * qayta ishlangan vaqt), `id` — qator kaliti (asl — `event_id`, takror — `dup:<id>`), `counts` — natija bo‘yicha
   * sonlar (natija filtrisiz, qolgan filtrlar bilan).
   */
  async webhooks(query: AdminWebhooksQueryDto) {
    const params: unknown[] = [];
    const where = ['TRUE'];
    this.add(where, params, 'event_id', query.eventId);
    this.add(where, params, 'shipment_id', query.shipmentId);
    this.add(where, params, 'parcel_id', query.sellerOrderId);
    this.add(where, params, 'status', query.status);
    this.add(where, params, 'order_id', query.orderId);
    this.add(where, params, 'processed_at', query.dateFrom, '>=');
    this.add(where, params, 'processed_at', query.dateTo, '<=');
    const base = `WHERE ${where.join(' AND ')}`;
    const withResult = [...where];
    const listParams = [...params];
    if (query.result) {
      listParams.push(query.result);
      withResult.push(`result = $${listParams.length}`);
    }
    const condition = `WHERE ${withResult.join(' AND ')}`;
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const journal = `(
      SELECT e.event_id AS id, e.event_id, e.shipment_id, e.parcel_id, e.status, e.occurred_at, e.processed_at,
             e.result, e.detail, e.order_id, e.payload, NULL::timestamptz AS duplicate_of
        FROM checkout.elchi_webhook_event e
      UNION ALL
      SELECT 'dup:' || d.id, d.event_id, COALESCE(d.shipment_id, e.shipment_id), e.parcel_id, d.status,
             d.occurred_at, d.received_at, 'DUPLICATE', NULL, COALESCE(d.order_id, e.order_id), d.payload,
             e.processed_at
        FROM checkout.elchi_webhook_duplicate d
        JOIN checkout.elchi_webhook_event e ON e.event_id = d.event_id
    ) w`;
    const rows = await this.dataSource.query(
      `SELECT id, event_id AS "eventId",
              shipment_id::text AS "shipmentId",
              parcel_id::text AS "sellerOrderId",
              status,occurred_at AS "occurredAt",processed_at AS "processedAt",
              result,detail,order_id::text AS "orderId",
              duplicate_of AS "duplicateOf",
              payload
         FROM ${journal}
         ${condition}
        ORDER BY processed_at DESC,id DESC
        LIMIT $${listParams.length + 1} OFFSET $${listParams.length + 2}`,
      [...listParams, limit, (page - 1) * limit],
    );
    const counted = (await this.dataSource.query(
      `SELECT result, count(*)::int AS n FROM ${journal} ${base} GROUP BY result`,
      params,
    )) as Array<{ result: string; n: number }>;
    const counts: Record<string, number> = {
      ALL: 0,
      APPLIED: 0,
      NOOP: 0,
      REJECTED: 0,
      IGNORED: 0,
      DUPLICATE: 0,
    };
    for (const { result, n } of counted) {
      counts[result] = Number(n);
      counts.ALL += Number(n);
    }
    const total = query.result ? (counts[query.result] ?? 0) : counts.ALL;
    return { ...this.page(rows, total, page, limit), counts };
  }

  private add(
    where: string[],
    params: unknown[],
    column: string,
    value: unknown,
    operator = '=',
  ): void {
    if (value === undefined || value === null || value === '') return;
    params.push(value);
    where.push(`${column} ${operator} $${params.length}`);
  }

  private page(items: unknown[], total: number, page: number, limit: number) {
    return {
      items,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }
}
