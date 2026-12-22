import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-110 (TZ 6.11 SAYT-5): takroriy xarid ulushi belgisi. Pul yozuvi odatiy — yetkazildi jurnalidagi AFFILIATE /
 * AFFILIATE_FEE qatori (HOLD → AVAILABLE, qaytarilsa teskari yozuv, balans va pul yechish o‘zgarmaydi). Bu jadval faqat
 * qaysi jurnal takroriy xarid ekanini saqlaydi — sotuvchi statistikasidagi «Takroriy xarid ulushi» uchun.
 */
export class Be110RepeatPurchaseShare1800000011811 implements MigrationInterface {
  name = 'Be110RepeatPurchaseShare1800000011811';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "finance"."repeat_purchase_share" (
        "journal_id" BIGINT PRIMARY KEY, -- finance.journal.id (FK yo‘q: jurnal testlari TRUNCATE qiladi)
        "order_id" VARCHAR(64) NOT NULL,
        "affiliate_id" VARCHAR(64) NOT NULL,
        "first_order_id" VARCHAR(64),
        "share_percent" NUMERIC(5,2) NOT NULL,
        "amount" BIGINT NOT NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "chk_finance_repeat_purchase_share_percent"
          CHECK ("share_percent" > 0 AND "share_percent" < 100),
        CONSTRAINT "chk_finance_repeat_purchase_share_amount" CHECK ("amount" >= 0)
      )
    `);
    await q.query(`
      CREATE INDEX "idx_finance_repeat_purchase_share_affiliate"
      ON "finance"."repeat_purchase_share" ("affiliate_id", "journal_id")
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "finance"."repeat_purchase_share"`);
  }
}
