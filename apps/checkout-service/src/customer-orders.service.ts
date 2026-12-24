import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  CustomerItemRow,
  CustomerOrderParcelDto,
  CustomerOrderRow,
  isLeadBigintId,
  LeadOrderStatus,
  PHONE_UZ_PATTERN,
} from '@app/common';
import { leadOrderNumber } from './lead-order-status.service';

const MAX_LEADS = 50;

/**
 * BE-107 (TZ 6.11 SAYT-3): mijozning arizalaridan ochilgan buyurtmalar. Faqat mijozga ko‘rinadigan ustunlar o‘qiladi —
 * optovik, sotuvchi, narx nusxasi (bazaviy, tasdiqlangan, haqlar), ism va manzil bu servisdan chiqmaydi (TC4).
 */
@Injectable()
export class CustomerOrdersService {
  constructor(private readonly dataSource: DataSource) {}

  /**
   * Telefon bu yerda ham tekshiriladi: lead-service bergan ID boshqa raqam buyurtmasini ocholmaydi. BE-127 niqoblagan
   * buyurtma (telefoni `*…`) `+998…` ga teng kelmaydi — qaytmaydi.
   */
  async byLeads(input: {
    phone: string;
    leadIds: string[];
  }): Promise<CustomerOrderRow[]> {
    const phone = input?.phone;
    const leadIds = (Array.isArray(input?.leadIds) ? input.leadIds : [])
      .filter(isLeadBigintId)
      .slice(0, MAX_LEADS);
    if (
      typeof phone !== 'string' ||
      !PHONE_UZ_PATTERN.test(phone) ||
      !leadIds.length
    )
      return [];
    const orders = (await this.dataSource.query(
      `SELECT id::text AS id, lead_id::text AS "leadId", status,
              delivery_shown::text AS "deliveryFee", total_amount::text AS "totalAmount"
         FROM checkout.sales_order
        WHERE customer_phone = $1 AND lead_id = ANY($2::bigint[])`,
      [phone, leadIds],
    )) as Array<{
      id: string;
      leadId: string;
      status: LeadOrderStatus;
      deliveryFee: string;
      totalAmount: string;
    }>;
    if (!orders.length) return [];
    const ids = [orders.map((order) => order.id)];
    const [items, parcels] = (await Promise.all([
      // BE-95: ikki posilkaga bo‘lingan tovar — mijozga bitta qator
      this.dataSource.query(
        `SELECT p.sales_order_id::text AS "orderId", MIN(i.product_id)::text AS "productId",
                MIN(i.product_name) AS name, SUM(i.quantity)::int AS quantity,
                MIN(i.unit_price)::text AS "unitPrice"
           FROM checkout.sales_order_item i
           JOIN checkout.parcel p ON p.id = i.parcel_id
          WHERE p.sales_order_id = ANY($1::bigint[])
          GROUP BY p.sales_order_id, COALESCE(i.split_of, i.id)
          ORDER BY COALESCE(i.split_of, i.id)`,
        ids,
      ),
      this.dataSource.query(
        `SELECT sales_order_id::text AS "orderId", elchi_shipment_id::text AS "trackingNumber",
                tracking_url AS "trackingUrl"
           FROM checkout.parcel WHERE sales_order_id = ANY($1::bigint[])
          ORDER BY parcel_seq, id`,
        ids,
      ),
    ])) as [
      Array<
        { orderId: string; unitPrice: string } & Omit<
          CustomerItemRow,
          'unitPrice'
        >
      >,
      Array<{ orderId: string } & CustomerOrderParcelDto>,
    ];
    return orders.map((order) => ({
      leadId: order.leadId,
      orderNumber: leadOrderNumber(order.id),
      status: order.status,
      deliveryFee: Number(order.deliveryFee),
      totalAmount: Number(order.totalAmount),
      items: items
        .filter((item) => item.orderId === order.id)
        .map(({ productId, name, quantity, unitPrice }) => ({
          productId,
          name,
          quantity,
          unitPrice: Number(unitPrice),
        })),
      parcels: parcels
        .filter((parcel) => parcel.orderId === order.id)
        .map(({ trackingNumber, trackingUrl }) => ({
          trackingNumber,
          trackingUrl,
        })),
    }));
  }
}
