import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-110 (TZ 6.11 SAYT-5): takroriy xarid belgisi — alohida jadval (buyurtma jadvaliga ustun qo‘shilmaydi):
 * - `order_repeat_purchase` — SITE buyurtmasi takroriy narxda yaratilgan; mijozni olib kelgan sotuvchi (shu telefonning
 *   birinchi yetkazilgan buyurtmasi sotuvchisi) va o‘sha paytdagi ulush foizi. `order.status.changed` dagi `repeat`.
 * - Telefon bo‘yicha lid buyurtmalari indeksi — birinchi yetkazilgan buyurtmani topish uchun.
 */
export class Be110RepeatPurchase1800000011810 implements MigrationInterface {
  name = 'Be110RepeatPurchase1800000011810';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "checkout"."order_repeat_purchase" (
        "order_id" BIGINT PRIMARY KEY REFERENCES "checkout"."sales_order"("id"),
        "affiliate_id" BIGINT NOT NULL,
        "first_order_id" BIGINT NOT NULL REFERENCES "checkout"."sales_order"("id"),
        "share_percent" NUMERIC(5,2) NOT NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "chk_checkout_order_repeat_purchase_percent"
          CHECK ("share_percent" > 0 AND "share_percent" < 100),
        CONSTRAINT "chk_checkout_order_repeat_purchase_first"
          CHECK ("first_order_id" <> "order_id")
      )
    `);
    await q.query(`
      CREATE INDEX "idx_checkout_order_repeat_purchase_affiliate"
      ON "checkout"."order_repeat_purchase" ("affiliate_id", "order_id")
    `);
    await q.query(`
      CREATE INDEX "idx_checkout_sales_order_lead_phone"
      ON "checkout"."sales_order" ("customer_phone", "id") WHERE "lead_id" IS NOT NULL
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(
      `DROP INDEX IF EXISTS "checkout"."idx_checkout_sales_order_lead_phone"`,
    );
    await q.query(`DROP TABLE "checkout"."order_repeat_purchase"`);
  }
}
