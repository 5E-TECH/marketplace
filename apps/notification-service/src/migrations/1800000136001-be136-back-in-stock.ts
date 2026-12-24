import { MigrationInterface, QueryRunner } from 'typeorm';

/** BE-136 (SAYT-2): «Qaytganda xabar bering» obunalari. Faqat yangi jadval — eskilari o‘zgarmaydi. */
export class Be136BackInStock1800000136001 implements MigrationInterface {
  name = 'Be136BackInStock1800000136001';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "notification"."back_in_stock_subscription" (
        "id" BIGSERIAL NOT NULL,
        "product_id" BIGINT NOT NULL,
        "phone" VARCHAR(20) NULL,
        "token_hash" VARCHAR(64) NOT NULL,
        "status" VARCHAR(15) NOT NULL DEFAULT 'ACTIVE',
        "expires_at" TIMESTAMPTZ NOT NULL,
        "closed_at" TIMESTAMPTZ NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "pk_back_in_stock_subscription" PRIMARY KEY ("id"),
        CONSTRAINT "chk_back_in_stock_status"
          CHECK ("status" IN ('ACTIVE', 'NOTIFIED', 'CANCELLED', 'EXPIRED')),
        CONSTRAINT "chk_back_in_stock_phone"
          CHECK (("status" = 'ACTIVE') = ("phone" IS NOT NULL))
      )`);
    await q.query(`
      CREATE UNIQUE INDEX "uq_back_in_stock_active"
        ON "notification"."back_in_stock_subscription" ("product_id", "phone")
        WHERE "status" = 'ACTIVE'`);
    await q.query(`
      CREATE INDEX "idx_back_in_stock_active_token"
        ON "notification"."back_in_stock_subscription" ("token_hash")
        WHERE "status" = 'ACTIVE'`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "notification"."back_in_stock_subscription"`);
  }
}
