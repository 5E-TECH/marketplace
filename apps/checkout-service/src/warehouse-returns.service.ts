import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  LeadOrderStatus,
  WarehouseReturnView,
  WHOLESALER_RETURN_STAGES,
  WholesalerReturningVariant,
} from '@app/common';

const ID = /^[1-9]\d{0,18}$/;

/**
 * BE-17 (TZ OMB-6, T5 «RETURNING → RETURNED_GRADED — omborchi»): omborga qaytayotgan lid posilkalari va saralash
 * uchun buyurtma ma’lumoti (posilka, Elchi raqami, tovarlar).
 */
@Injectable()
export class WarehouseReturnsService {
  constructor(private readonly dataSource: DataSource) {}

  async list(): Promise<WarehouseReturnView[]> {
    const orders = (await this.dataSource.query(
      `SELECT o.id::text AS "orderId", o.status, p.id::text AS "parcelId",
              p.elchi_shipment_id::text AS "shipmentId", p.tracking_url AS "trackingUrl", o.updated_at AS "updatedAt"
         FROM checkout.sales_order o
         -- BE-95: bo‘lingan buyurtma bitta qator (1-posilka), tovarlar — butun buyurtma
         JOIN checkout.parcel p ON p.sales_order_id = o.id AND p.parcel_seq = 1
        WHERE o.source IS NOT NULL AND o.status = $1
        ORDER BY o.updated_at, o.id
        LIMIT 200`,
      [LeadOrderStatus.RETURNING],
    )) as Array<Omit<WarehouseReturnView, 'items'>>;
    return this.withItems(orders);
  }

  async info(input: { orderId: string }): Promise<WarehouseReturnView> {
    const orderId = String(input?.orderId ?? '');
    if (!ID.test(orderId)) throw new NotFoundException('Buyurtma topilmadi');
    const orders = (await this.dataSource.query(
      `SELECT o.id::text AS "orderId", o.status, p.id::text AS "parcelId",
              p.elchi_shipment_id::text AS "shipmentId", p.tracking_url AS "trackingUrl", o.updated_at AS "updatedAt"
         FROM checkout.sales_order o
         JOIN checkout.parcel p ON p.sales_order_id = o.id AND p.parcel_seq = 1
        WHERE o.id = $1 AND o.source IS NOT NULL`,
      [orderId],
    )) as Array<Omit<WarehouseReturnView, 'items'>>;
    if (!orders.length) throw new NotFoundException('Buyurtma topilmadi');
    return (await this.withItems(orders))[0];
  }

  /**
   * BE-25 (FE-23 §9): optovik kabineti «Jarayonda — qaytmoqda». Mijoz olmagan lid posilkalaridagi shu optovik qatorlari
   * (`WHOLESALER_RETURN_STAGES`): `RETURNING` — omborda saralanmoqda, `REFUSED` — Elchi’da. Qator optovigi —
   * `sales_order_item.wholesaler_id` (upsell bilan aralash buyurtmada har tovar o‘z optovigi), eski qatorda — posilka
   * optovigi. Dona — `sales_order_item.quantity`, variant bo‘yicha; gateway mahsulotga yig‘adi. Variantlar — catalog dan
   * (o‘chirilgan mahsulotlarniki ham), 0 li variant qaytmaydi. Qisman indeks `idx_checkout_sales_order_returning` —
   * butun buyurtmalar jadvali ko‘rilmaydi.
   */
  async wholesalerReturning(input: {
    wholesalerId: string;
    variantIds: string[];
  }): Promise<WholesalerReturningVariant[]> {
    const wholesalerId = String(input?.wholesalerId ?? '');
    if (!ID.test(wholesalerId))
      throw new BadRequestException({
        message: 'Optovik ID si noto‘g‘ri',
        details: [{ field: 'wholesalerId', error: 'Optovik ID si noto‘g‘ri' }],
      });
    const variantIds = [
      ...new Set(
        (Array.isArray(input?.variantIds) ? input.variantIds : [])
          .map(String)
          .filter((id) => ID.test(id)),
      ),
    ];
    if (!variantIds.length) return [];
    const sorting: readonly string[] = WHOLESALER_RETURN_STAGES.SORTING;
    const atCourier: readonly string[] = WHOLESALER_RETURN_STAGES.AT_COURIER;
    const rows = (await this.dataSource.query(
      `SELECT i.variant_id::text AS "variantId",
              COALESCE(SUM(i.quantity) FILTER (WHERE o.status = ANY($3::text[])), 0)::int AS sorting,
              COALESCE(SUM(i.quantity) FILTER (WHERE o.status = ANY($4::text[])), 0)::int AS "atCourier"
         FROM checkout.sales_order o
         JOIN checkout.parcel p ON p.sales_order_id = o.id
         JOIN checkout.sales_order_item i ON i.parcel_id = p.id
        WHERE o.source IS NOT NULL AND o.status = ANY($5::text[])
          AND COALESCE(i.wholesaler_id, p.shop_id) = $1
          AND i.variant_id = ANY($2::bigint[])
        GROUP BY i.variant_id
        ORDER BY i.variant_id`,
      [
        wholesalerId,
        variantIds,
        sorting,
        atCourier,
        [...sorting, ...atCourier],
      ],
    )) as WholesalerReturningVariant[];
    return rows
      .map((row) => ({
        variantId: row.variantId,
        sorting: Number(row.sorting),
        atCourier: Number(row.atCourier),
      }))
      .filter((row) => row.sorting + row.atCourier > 0);
  }

  private async withItems(
    orders: Array<Omit<WarehouseReturnView, 'items'>>,
  ): Promise<WarehouseReturnView[]> {
    if (!orders.length) return [];
    const items = (await this.dataSource.query(
      `SELECT p.sales_order_id::text AS "orderId", i.variant_id::text AS "variantId",
              i.product_name AS "productName", i.sku, i.barcode, i.quantity
         FROM checkout.sales_order_item i
         JOIN checkout.parcel p ON p.id = i.parcel_id
        WHERE p.sales_order_id = ANY($1::bigint[])
        ORDER BY i.id`,
      [orders.map((order) => order.orderId)],
    )) as Array<WarehouseReturnView['items'][number] & { orderId: string }>;
    return orders.map((order) => ({
      ...order,
      items: items
        .filter((item) => item.orderId === order.orderId)
        .map((item) => ({
          variantId: item.variantId,
          productName: item.productName,
          sku: item.sku,
          barcode: item.barcode,
          quantity: Number(item.quantity),
        })),
    }));
  }
}
