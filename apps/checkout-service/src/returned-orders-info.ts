import { DataSource } from 'typeorm';
import {
  LeadOrderStatus,
  returnReceiptNumber,
  ReturnedOrderInfo,
} from '@app/common';

const ID = /^[1-9]\d{0,18}$/;
/** Bir so‘rovda shuncha buyurtma (gateway kunlik ro‘yxati 500 qator bilan cheklangan). */
const MAX_ORDERS = 1000;

/**
 * BE-25 (FE-18 §3.2, §3.4): saralangan buyurtmalar uchun ma’lumot — QR, Elchi raqami, sabab (mijoz olmadi / mijoz
 * qaytardi, BE-44 so‘rovi bo‘lsa — qaytardi), sabab vaqti, qabul akti va omborga kelgan payt, tovar nomlari. Lid
 * buyurtmasi emas yoki topilmagani — tushib qoladi.
 */
export async function returnedOrdersInfo(
  dataSource: DataSource,
  input: { orderIds?: unknown },
): Promise<ReturnedOrderInfo[]> {
  const ids = [
    ...new Set(
      (Array.isArray(input?.orderIds) ? input.orderIds : [])
        .map(String)
        .filter((id) => ID.test(id)),
    ),
  ].slice(0, MAX_ORDERS);
  if (!ids.length) return [];
  const rows = (await dataSource.query(
    `SELECT o.id::text AS "orderId", o.status,
            p.elchi_shipment_id::text AS "shipmentId", p.qr_code_token AS "qrCodeToken",
            req.at AS "requestedAt", ref.at AS "refusedAt",
            l.receipt_id::text AS "receiptId", l.scanned_at AS "arrivedAt",
            items.products
       FROM checkout.sales_order o
       -- BE-95: bo‘lingan buyurtma bitta qator (1-posilka), tovarlar — butun buyurtma (BE-17 ro‘yxati bilan bir xil)
       JOIN checkout.parcel p ON p.sales_order_id = o.id AND p.parcel_seq = 1
       LEFT JOIN LATERAL (
         SELECT MAX(h.created_at) AS at FROM checkout.order_status_history h
          WHERE h.order_id = o.id AND h.accepted AND h.to_status = $2
       ) req ON TRUE
       LEFT JOIN LATERAL (
         SELECT MAX(h.created_at) AS at FROM checkout.order_status_history h
          WHERE h.order_id = o.id AND h.accepted AND h.to_status = $3
       ) ref ON TRUE
       LEFT JOIN checkout.return_receipt_line l ON l.order_id = o.id
       LEFT JOIN LATERAL (
         SELECT json_object_agg(i.variant_id::text, i.product_name) AS products
           FROM checkout.sales_order_item i
           JOIN checkout.parcel ip ON ip.id = i.parcel_id
          WHERE ip.sales_order_id = o.id
       ) items ON TRUE
      WHERE o.id = ANY($1::bigint[]) AND o.source IS NOT NULL`,
    [ids, LeadOrderStatus.RETURN_REQUESTED, LeadOrderStatus.REFUSED],
  )) as Array<{
    orderId: string;
    status: string;
    shipmentId: string | null;
    qrCodeToken: string | null;
    requestedAt: Date | null;
    refusedAt: Date | null;
    receiptId: string | null;
    arrivedAt: Date | null;
    products: Record<string, string> | null;
  }>;
  const iso = (value: Date | null) =>
    value ? new Date(value).toISOString() : null;
  return rows.map((row) => ({
    orderId: row.orderId,
    status: row.status,
    shipmentId: row.shipmentId,
    qrCodeToken: row.qrCodeToken,
    reason: row.requestedAt ? 'CUSTOMER_RETURN' : 'REFUSED',
    reasonAt: iso(row.requestedAt ?? row.refusedAt),
    arrivedAt: iso(row.arrivedAt),
    receiptId: row.receiptId ? returnReceiptNumber(row.receiptId) : null,
    products: row.products ?? {},
  }));
}
