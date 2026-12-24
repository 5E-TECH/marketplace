import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-25 (FE-14 «Sozlamalar», ADM-2):
 *
 * - `price_policy_schedule` (§1) — rejalashtirilgan narx sozlamasi: faqat o‘zgargan maydonlar (`values`), kuchga kirish
 *   vaqti, kim va izoh. Vaqti kelgan qator o‘qishda global sozlama ustiga qo‘yiladi (fon jarayoni yo‘q); darhol
 *   o‘zgarishdan oldin `price_policy` ga yoziladi — `applied_at`. Bekor qilingani o‘chmaydi (`cancelled_*`).
 *   Bir darajada bir vaqtga bitta amaldagi yozuv — qisman UNIQUE indeks (poygada ham 409).
 * - `elchi_tariff` (§3) — kelgusi tarifni tuzatgan (`updated_by`) va bekor qilgan (`cancelled_*`, `is_deleted`) iz.
 */
export class PricePolicySchedule1800000010350 implements MigrationInterface {
  name = 'PricePolicySchedule1800000010350';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "catalog"."price_policy_schedule" (
        "id" BIGSERIAL PRIMARY KEY,
        "scope" VARCHAR(10) NOT NULL,
        "scope_id" BIGINT,
        "values" JSONB NOT NULL,
        "effective_from" TIMESTAMPTZ NOT NULL,
        "changed_by" BIGINT NOT NULL,
        "comment" TEXT,
        "applied_at" TIMESTAMPTZ,
        "cancelled_at" TIMESTAMPTZ,
        "cancelled_by" BIGINT,
        "cancel_comment" TEXT,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "is_deleted" BOOLEAN NOT NULL DEFAULT FALSE,
        CONSTRAINT "chk_catalog_pps_scope" CHECK (
          "scope" IN ('GLOBAL', 'CATEGORY', 'PRODUCT') AND ("scope" = 'GLOBAL') = ("scope_id" IS NULL)
        ),
        CONSTRAINT "chk_catalog_pps_values" CHECK (
          jsonb_typeof("values") = 'object' AND "values" <> '{}'::jsonb
        ),
        CONSTRAINT "chk_catalog_pps_cancelled" CHECK (
          ("cancelled_at" IS NULL) = ("cancelled_by" IS NULL)
          AND ("cancelled_at" IS NULL OR "applied_at" IS NULL)
        )
      )
    `);
    await q.query(`
      CREATE UNIQUE INDEX "uq_catalog_price_policy_schedule_active"
        ON "catalog"."price_policy_schedule" ("scope", COALESCE("scope_id", 0), "effective_from")
        WHERE "cancelled_at" IS NULL AND "is_deleted" = FALSE
    `);
    // o‘qishda: hali qo‘llanmagan va bekor qilinmagan qatorlar (vaqt tartibida)
    await q.query(`
      CREATE INDEX "idx_catalog_price_policy_schedule_pending"
        ON "catalog"."price_policy_schedule" ("effective_from", "id")
        WHERE "applied_at" IS NULL AND "cancelled_at" IS NULL AND "is_deleted" = FALSE
    `);

    await q.query(`
      ALTER TABLE "catalog"."elchi_tariff"
        ADD COLUMN "updated_by" BIGINT,
        ADD COLUMN "cancelled_at" TIMESTAMPTZ,
        ADD COLUMN "cancelled_by" BIGINT,
        ADD COLUMN "cancel_comment" TEXT,
        ADD CONSTRAINT "chk_catalog_elchi_tariff_cancelled" CHECK (
          ("cancelled_at" IS NULL) = ("cancelled_by" IS NULL)
          AND ("cancelled_at" IS NULL OR "is_deleted" = TRUE)
        )
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE "catalog"."elchi_tariff"
        DROP CONSTRAINT IF EXISTS "chk_catalog_elchi_tariff_cancelled",
        DROP COLUMN IF EXISTS "cancel_comment",
        DROP COLUMN IF EXISTS "cancelled_by",
        DROP COLUMN IF EXISTS "cancelled_at",
        DROP COLUMN IF EXISTS "updated_by"
    `);
    await q.query(`DROP TABLE IF EXISTS "catalog"."price_policy_schedule"`);
  }
}
