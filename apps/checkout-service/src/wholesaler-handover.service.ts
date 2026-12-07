import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  handoverActNumber,
  shortPersonName,
  staffRoleLabel,
  UserNamesClient,
  WHOLESALER_MOVEMENTS_LIMIT,
  WholesalerHandoverActPdfInput,
  WholesalerHandoversInput,
  WholesalerHandoversResult,
} from '@app/common';
import { leadOrderNumber } from './lead-order-status.service';
import {
  ShippingLabelDocument,
  ShippingLabelService,
} from './shipping-label.service';

const ID = /^[1-9]\d{0,18}$/;

/** Maydon xatosi — gateway javobida `details[{field, error}]`. */
function fieldError(field: string, error: string): never {
  throw new BadRequestException({
    message: error,
    details: [{ field, error }],
  });
}

function wholesalerIdOf(input: { wholesalerId?: unknown } | undefined) {
  const wholesalerId = String(input?.wholesalerId ?? '');
  if (!ID.test(wholesalerId))
    fieldError('wholesalerId', 'Optovik ID si noto‘g‘ri');
  return wholesalerId;
}

const ids = (values: unknown): string[] => [
  ...new Set(
    (Array.isArray(values) ? values : [])
      .map((value) => String(value ?? ''))
      .filter((value) => ID.test(value)),
  ),
];

/**
 * BE-25 (FE-23 §9): optovik kabinetidagi Elchi’ga topshirish aktlari — qoldiq harakatlari jurnali uchun. Optovik
 * qatori — `COALESCE(sales_order_item.wholesaler_id, parcel.shop_id)` (upsell bilan aralash buyurtmada qator optovigi,
 * eski qatorda posilka optovigi): son, posilka va PDF qatorlari faqat shu optovikniki, boshqa optovik tovari
 * ko‘rinmaydi.
 */
@Injectable()
export class WholesalerHandoverService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly labels: ShippingLabelService,
    @Optional() private readonly names?: UserNamesClient,
  ) {}

  /**
   * - `last` — optovik mahsulotlari (`productIds`, o‘chirilganlari ham) qatori bor eng oxirgi akt: `quantity` — undagi
   *   shu optovik qatorlari donasi, `parcels` — shunday qatori bor posilkalar. Hali topshirilmagan — null.
   * - `orders` — berilgan buyurtmalardan topshirish aktiga kirganlari (posilkasida shu optovik qatori bor), buyurtma →
   *   akt. Jurnal sahifasiga bitta so‘rov (1000 tagacha buyurtma).
   */
  async handovers(
    input: WholesalerHandoversInput,
  ): Promise<WholesalerHandoversResult> {
    const wholesalerId = wholesalerIdOf(input);
    const productIds = ids(input?.productIds);
    const orderIds = ids(input?.orderIds);
    if (orderIds.length > WHOLESALER_MOVEMENTS_LIMIT)
      fieldError(
        'orderIds',
        `Bir so‘rovda ko‘pi bilan ${WHOLESALER_MOVEMENTS_LIMIT} ta buyurtma`,
      );
    const [last] = productIds.length
      ? ((await this.dataSource.query(
          `WITH own AS (
             SELECT hi.act_id, hi.parcel_id, i.quantity
               FROM checkout.sales_order_item i
               JOIN checkout.parcel p ON p.id = i.sales_order_seller_id
               JOIN checkout.handover_act_item hi ON hi.parcel_id = p.id
              WHERE i.product_id = ANY($2::bigint[])
                AND COALESCE(i.wholesaler_id, p.shop_id) = $1::bigint
           ), last AS (
             SELECT a.id, a.created_at
               FROM checkout.handover_act a
              WHERE a.id IN (SELECT act_id FROM own)
              ORDER BY a.created_at DESC, a.id DESC
              LIMIT 1
           )
           SELECT last.id::text AS "actId", last.created_at AS at,
                  COUNT(DISTINCT own.parcel_id)::int AS parcels, SUM(own.quantity)::int AS quantity
             FROM last
             JOIN own ON own.act_id = last.id
            GROUP BY last.id, last.created_at`,
          [wholesalerId, productIds],
        )) as Array<{
          actId: string;
          at: Date;
          parcels: number;
          quantity: number;
        }>)
      : [];
    const orders = orderIds.length
      ? ((await this.dataSource.query(
          `SELECT DISTINCT p.sales_order_id::text AS "orderId", hi.act_id::text AS "actId"
             FROM checkout.parcel p
             JOIN checkout.handover_act_item hi ON hi.parcel_id = p.id
            WHERE p.sales_order_id = ANY($2::bigint[])
              AND EXISTS (
                SELECT 1 FROM checkout.sales_order_item i
                 WHERE i.sales_order_seller_id = p.id
                   AND COALESCE(i.wholesaler_id, p.shop_id) = $1::bigint
              )
            ORDER BY 1, 2`,
          [wholesalerId, orderIds],
        )) as Array<{ orderId: string; actId: string }>)
      : [];
    return {
      last: last
        ? {
            actId: last.actId,
            at: new Date(last.at).toISOString(),
            quantity: Number(last.quantity),
            parcels: Number(last.parcels),
          }
        : null,
      orders,
    };
  }

  /**
   * Topshirish aktidan ko‘chirma (`T-…`): faqat shu optovik qatorlari — buyurtma `L-…`, Elchi posilkasi, mahsulot,
   * soni; QR (skan tokeni) yo‘q. Akt yo‘q yoki unda optovik qatori yo‘q — 404 (borligi oshkor qilinmaydi). Aktni tuzgan
   * omborchi — qisqa ism (asl aktda bosilgani kabi); identity javob bermasa — «—».
   */
  async actPdf(
    input: WholesalerHandoverActPdfInput,
  ): Promise<ShippingLabelDocument> {
    const wholesalerId = wholesalerIdOf(input);
    const actId = String(input?.actId ?? '');
    if (!ID.test(actId)) throw new NotFoundException('Akt topilmadi');
    const [act] = (await this.dataSource.query(
      `SELECT id::text AS id, created_by::text AS "createdBy",
              to_char(created_at AT TIME ZONE 'Asia/Tashkent', 'YYYY-MM-DD HH24:MI') AS "createdAt"
         FROM checkout.handover_act WHERE id = $1`,
      [actId],
    )) as Array<{ id: string; createdBy: string; createdAt: string }>;
    const lines = act
      ? ((await this.dataSource.query(
          `SELECT hi.order_id::text AS "orderId", hi.shipment_id::text AS "shipmentId",
                  i.product_name AS "productName", i.sku, i.quantity
             FROM checkout.handover_act_item hi
             JOIN checkout.parcel p ON p.id = hi.parcel_id
             JOIN checkout.sales_order_item i ON i.sales_order_seller_id = p.id
            WHERE hi.act_id = $1 AND COALESCE(i.wholesaler_id, p.shop_id) = $2::bigint
            ORDER BY hi.id, i.id`,
          [actId, wholesalerId],
        )) as Array<{
          orderId: string;
          shipmentId: string;
          productName: string;
          sku: string | null;
          quantity: number;
        }>)
      : [];
    if (!lines.length) throw new NotFoundException('Akt topilmadi');
    const who = (await this.names?.lookup([act.createdBy]))?.get(
      String(act.createdBy),
    );
    const role = who ? staffRoleLabel(who.role) : '';
    return this.labels.generateHandoverExtract({
      number: handoverActNumber(act.id),
      createdAt: act.createdAt,
      createdByLabel: who?.name
        ? `${shortPersonName(who.name)}${role ? `, ${role}` : ''}`
        : null,
      lines: lines.map((line) => ({
        orderNumber: leadOrderNumber(line.orderId),
        shipmentId: line.shipmentId,
        productName: line.productName,
        sku: line.sku,
        quantity: Number(line.quantity),
      })),
    });
  }
}
