import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-70: eski do‘kon modeli nomlari bazadan olib tashlanadi (BE-19 izohi: «ko‘rinish BE-29 da o‘chiriladi»).
 * - `sales_order_seller` ko‘rinishi (view) — kod endi faqat `parcel` jadvalidan o‘qiydi va yozadi.
 * - `sales_order_seller_history` → `parcel_history` (ID va yozuvlar saqlanadi).
 * - Ustunlar `sales_order_seller_id` → `parcel_id`: `sales_order_item`, `return_request`, `elchi_webhook_event`.
 *   Postgres’da nom almashtirish faqat katalogni o‘zgartiradi (ma’lumot ko‘chirilmaydi); FK va indekslar ergashadi.
 * Ma’lumot o‘chmaydi. Down — eski nomlar va ko‘rinish qayta yaratiladi.
 */
export class DropLegacySellerOrder1800000011700 implements MigrationInterface {
  name = 'DropLegacySellerOrder1800000011700';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`DROP VIEW IF EXISTS "checkout"."sales_order_seller"`);
    await q.query(
      `ALTER TABLE "checkout"."sales_order_seller_history" RENAME TO "parcel_history"`,
    );
    await q.query(
      `ALTER SEQUENCE "checkout"."sales_order_seller_history_id_seq" RENAME TO "parcel_history_id_seq"`,
    );
    for (const table of [
      'parcel_history',
      'sales_order_item',
      'return_request',
      'elchi_webhook_event',
    ])
      await q.query(
        `ALTER TABLE "checkout"."${table}" RENAME COLUMN "sales_order_seller_id" TO "parcel_id"`,
      );
  }

  async down(q: QueryRunner): Promise<void> {
    for (const table of [
      'parcel_history',
      'sales_order_item',
      'return_request',
      'elchi_webhook_event',
    ])
      await q.query(
        `ALTER TABLE "checkout"."${table}" RENAME COLUMN "parcel_id" TO "sales_order_seller_id"`,
      );
    await q.query(
      `ALTER SEQUENCE "checkout"."parcel_history_id_seq" RENAME TO "sales_order_seller_history_id_seq"`,
    );
    await q.query(
      `ALTER TABLE "checkout"."parcel_history" RENAME TO "sales_order_seller_history"`,
    );
    await q.query(
      `CREATE VIEW "checkout"."sales_order_seller" AS SELECT * FROM "checkout"."parcel"`,
    );
  }
}
