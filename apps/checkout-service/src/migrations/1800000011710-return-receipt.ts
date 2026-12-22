import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-25 (FE-18 §4, `hujjat-qaytgan-qabul`): Elchi kuryeridan qaytgan posilkalarni qabul qilish.
 *
 * - `return_receipt` — akt (`QQ-0020` = `id`): `OPEN` → `DONE` | `SHORT` | `CANCELLED`. `expected_count` — kuryer
 *   ro‘yxatidagi son (ixtiyoriy); yakunda qabul qilingani kam bo‘lsa `SHORT`, izoh (`courier_note`) bilan.
 * - `return_receipt_line` — qabul qilingan posilka. Buyurtma bir marta qabul qilinadi (UNIQUE `order_id`): bekor qilish
 *   faqat skansiz aktda, shuning uchun qator o‘chmaydi.
 * - `return_parcel_alert` — ro‘yxatda yo‘q posilka (§4.3): kod, topilgan buyurtma, kim; adminlarga xabar — outbox.
 */
export class ReturnReceipt1800000011710 implements MigrationInterface {
  name = 'ReturnReceipt1800000011710';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "checkout"."return_receipt" (
        "id" BIGSERIAL PRIMARY KEY,
        "status" VARCHAR(12) NOT NULL DEFAULT 'OPEN',
        "elchi_list_no" VARCHAR(60),
        "expected_count" INT,
        "courier_note" VARCHAR(1000),
        "created_by" BIGINT NOT NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "finished_by" BIGINT,
        "finished_at" TIMESTAMPTZ,
        "cancelled_by" BIGINT,
        "cancelled_at" TIMESTAMPTZ,
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "chk_checkout_return_receipt_status"
          CHECK ("status" IN ('OPEN', 'DONE', 'SHORT', 'CANCELLED')),
        CONSTRAINT "chk_checkout_return_receipt_expected"
          CHECK ("expected_count" IS NULL OR "expected_count" > 0),
        CONSTRAINT "chk_checkout_return_receipt_finished"
          CHECK ("status" NOT IN ('DONE', 'SHORT') OR ("finished_at" IS NOT NULL AND "finished_by" IS NOT NULL)),
        CONSTRAINT "chk_checkout_return_receipt_cancelled"
          CHECK ("status" <> 'CANCELLED' OR "cancelled_at" IS NOT NULL)
      )
    `);
    await q.query(`
      CREATE INDEX "idx_checkout_return_receipt_created"
        ON "checkout"."return_receipt" ("created_at", "id")
    `);
    await q.query(`
      CREATE TABLE "checkout"."return_receipt_line" (
        "id" BIGSERIAL PRIMARY KEY,
        "receipt_id" BIGINT NOT NULL REFERENCES "checkout"."return_receipt"("id"),
        "order_id" BIGINT NOT NULL REFERENCES "checkout"."sales_order"("id"),
        "scanned_code" VARCHAR(128) NOT NULL,
        "scanned_by" BIGINT NOT NULL,
        "scanned_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "uq_checkout_return_receipt_line_order" UNIQUE ("order_id")
      )
    `);
    await q.query(`
      CREATE INDEX "idx_checkout_return_receipt_line_receipt"
        ON "checkout"."return_receipt_line" ("receipt_id", "id")
    `);
    await q.query(`
      CREATE TABLE "checkout"."return_parcel_alert" (
        "id" BIGSERIAL PRIMARY KEY,
        "code" VARCHAR(128) NOT NULL,
        "order_id" BIGINT,
        "receipt_id" BIGINT REFERENCES "checkout"."return_receipt"("id"),
        "reported_by" BIGINT NOT NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query('DROP TABLE IF EXISTS "checkout"."return_parcel_alert"');
    await q.query('DROP TABLE IF EXISTS "checkout"."return_receipt_line"');
    await q.query('DROP TABLE IF EXISTS "checkout"."return_receipt"');
  }
}
