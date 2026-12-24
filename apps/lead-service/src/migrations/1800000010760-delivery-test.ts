import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-102 (NRX-11): yetkazish rejimi sinovi.
 * - `delivery_test` — mahsulot, ikki rejim, davr; bir mahsulotda kesishgan davrli ikki faol sinov kod darajasida
 *   (mahsulot qulfi bilan) rad etiladi.
 * - `delivery_test_page` — sahifa guruhi (A/B), bir marta yoziladi.
 * - `lead.delivery_test_id`, `lead.delivery_test_mode` — lid yozilgan paytdagi sinov va rejim (narx nusxasi muhri).
 * - `lead.platform_income` — buyurtma narx nusxasidan platforma ulushi (hisobotdagi «platforma natijasi»).
 * Boshqa jadvallarga bog‘liq emas: lead jadvalini o‘zi yaratadigan eski integratsion testlarda ham ishlaydi.
 */
export class DeliveryTest1800000010760 implements MigrationInterface {
  name = 'DeliveryTest1800000010760';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "lead"."delivery_test" (
        "id" BIGSERIAL PRIMARY KEY,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "is_deleted" BOOLEAN NOT NULL DEFAULT false,
        "product_id" BIGINT NOT NULL,
        "mode_a" VARCHAR(10) NOT NULL,
        "mode_b" VARCHAR(10) NOT NULL,
        "starts_at" TIMESTAMPTZ NOT NULL,
        "ends_at" TIMESTAMPTZ NOT NULL,
        "stopped_at" TIMESTAMPTZ,
        "created_by" BIGINT,
        "stopped_by" BIGINT,
        CONSTRAINT "chk_lead_delivery_test_modes" CHECK (
          "mode_a" IN ('SEPARATE', 'PARTIAL', 'FREE') AND "mode_b" IN ('SEPARATE', 'PARTIAL', 'FREE')
          AND "mode_a" <> "mode_b"
        ),
        CONSTRAINT "chk_lead_delivery_test_period" CHECK ("ends_at" > "starts_at")
      )
    `);
    await q.query(
      `CREATE INDEX "idx_lead_delivery_test_product" ON "lead"."delivery_test" ("product_id", "starts_at")`,
    );
    await q.query(`
      CREATE TABLE "lead"."delivery_test_page" (
        "id" BIGSERIAL PRIMARY KEY,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "is_deleted" BOOLEAN NOT NULL DEFAULT false,
        "test_id" BIGINT NOT NULL REFERENCES "lead"."delivery_test" ("id"),
        "stream_id" BIGINT NOT NULL,
        "arm" VARCHAR(1) NOT NULL CHECK ("arm" IN ('A', 'B'))
      )
    `);
    await q.query(
      `CREATE UNIQUE INDEX "uq_lead_delivery_test_page" ON "lead"."delivery_test_page" ("test_id", "stream_id")`,
    );
    await q.query(`
      ALTER TABLE "lead"."lead"
        ADD COLUMN "delivery_test_id" BIGINT,
        ADD COLUMN "delivery_test_mode" VARCHAR(10),
        ADD COLUMN "platform_income" BIGINT
    `);
    await q.query(
      `CREATE INDEX "idx_lead_lead_delivery_test" ON "lead"."lead" ("delivery_test_id")
         WHERE "delivery_test_id" IS NOT NULL`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS "lead"."idx_lead_lead_delivery_test"`);
    await q.query(`
      ALTER TABLE "lead"."lead"
        DROP COLUMN "platform_income",
        DROP COLUMN "delivery_test_mode",
        DROP COLUMN "delivery_test_id"
    `);
    await q.query(`DROP TABLE "lead"."delivery_test_page"`);
    await q.query(`DROP TABLE "lead"."delivery_test"`);
  }
}
