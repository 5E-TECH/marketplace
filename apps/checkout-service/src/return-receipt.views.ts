import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  returnReceiptNumber,
  ReturnReceiptDto,
  ReturnReceiptLineDto,
  ReturnReceiptStatus,
  shortPersonName,
  UserNamesClient,
} from '@app/common';

interface ReceiptRow {
  id: string;
  status: ReturnReceiptStatus;
  elchiListNo: string | null;
  expectedCount: number | null;
  courierNote: string | null;
  createdBy: string;
  createdAt: Date;
  finishedAt: Date | null;
}

interface LineRow {
  receiptId: string;
  orderId: string;
  productName: string | null;
  barcode: string | null;
  shipmentId: string | null;
  qrCodeToken: string | null;
  scannedBy: string;
  scannedAt: Date;
}

const iso = (value: Date | string | null) =>
  value === null ? null : new Date(value).toISOString();

/**
 * BE-25 (FE-18 §4): qabul akti ko‘rinishi — akt, qabul qilingan posilkalar (tovar nomi, shtrix-kod, Elchi raqami, QR)
 * va xodimlarning qisqa ismi («Otabek N.»; identity javob bermasa null).
 */
@Injectable()
export class ReturnReceiptViews {
  constructor(
    private readonly dataSource: DataSource,
    private readonly names: UserNamesClient,
  ) {}

  /** Aktlar berilgan tartibda; topilmagani tushib qoladi. */
  async many(ids: string[]): Promise<ReturnReceiptDto[]> {
    if (!ids.length) return [];
    const receipts = (await this.dataSource.query(
      `SELECT id::text, status, elchi_list_no AS "elchiListNo", expected_count AS "expectedCount",
              courier_note AS "courierNote", created_by::text AS "createdBy", created_at AS "createdAt",
              finished_at AS "finishedAt"
         FROM checkout.return_receipt WHERE id = ANY($1::bigint[])`,
      [ids],
    )) as ReceiptRow[];
    const lines = (await this.dataSource.query(
      `SELECT l.receipt_id::text AS "receiptId", l.order_id::text AS "orderId",
              items."productName", items.barcode,
              p.elchi_shipment_id::text AS "shipmentId", p.qr_code_token AS "qrCodeToken",
              l.scanned_by::text AS "scannedBy", l.scanned_at AS "scannedAt"
         FROM checkout.return_receipt_line l
         -- BE-95: bo‘lingan buyurtma bitta qator — skanerlangan posilka (buyurtma raqami bilan qabul qilinsa — 1-posilka),
         -- tovarlar — butun buyurtma, ikki posilkaga bo‘lingan qator (\`split_of\`) bir marta
         LEFT JOIN LATERAL (
           SELECT x.elchi_shipment_id, x.qr_code_token
             FROM checkout.parcel x WHERE x.sales_order_id = l.order_id
            ORDER BY (x.qr_code_token IS NOT DISTINCT FROM l.scanned_code
                      OR x.elchi_shipment_id::text IS NOT DISTINCT FROM l.scanned_code) DESC, x.parcel_seq, x.id
            LIMIT 1
         ) p ON TRUE
         LEFT JOIN LATERAL (
           SELECT string_agg(i.product_name, ' + ' ORDER BY i.id) AS "productName",
                  (array_agg(i.barcode ORDER BY i.id))[1] AS barcode
             FROM checkout.sales_order_item i
             JOIN checkout.parcel ip ON ip.id = i.parcel_id
            WHERE ip.sales_order_id = l.order_id AND i.split_of IS NULL
         ) items ON TRUE
        WHERE l.receipt_id = ANY($1::bigint[])
        ORDER BY l.scanned_at, l.id`,
      [ids],
    )) as LineRow[];
    const names = await this.names.lookup([
      ...receipts.map((row) => row.createdBy),
      ...lines.map((row) => row.scannedBy),
    ]);
    const short = (id: string) => {
      const name = names.get(String(id))?.name;
      return name ? shortPersonName(name) : null;
    };
    const byId = new Map(receipts.map((row) => [row.id, row]));
    return ids
      .map((id) => byId.get(String(id)))
      .filter((row): row is ReceiptRow => !!row)
      .map((row) => ({
        id: returnReceiptNumber(row.id),
        status: row.status,
        arrivedAt: iso(row.createdAt)!,
        finishedAt: iso(row.finishedAt),
        elchiListNo: row.elchiListNo,
        expectedCount:
          row.expectedCount === null ? null : Number(row.expectedCount),
        courierNote: row.courierNote,
        createdBy: short(row.createdBy),
        lines: lines
          .filter((line) => line.receiptId === row.id)
          .map((line): ReturnReceiptLineDto => ({
            orderId: line.orderId,
            productName: line.productName ?? `Buyurtma L-${line.orderId}`,
            barcode: line.barcode,
            shipmentId: line.shipmentId,
            qrCodeToken: line.qrCodeToken,
            scannedAt: iso(line.scannedAt)!,
            scannedBy: short(line.scannedBy),
          })),
      }));
  }
}
