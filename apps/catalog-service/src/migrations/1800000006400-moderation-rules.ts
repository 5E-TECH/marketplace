import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-64 (ADM-1, TZ 8 «Reklama va BAD», EQ-10): taqiqlangan tovar turlari va mahsulot tasdig‘idagi tekshiruv ro‘yxati.
 *
 * - `banned_item` — nom, sabab, manba hujjati, ixtiyoriy toifa. O‘chirish yumshoq (`is_deleted`, `deleted_at`,
 *   `deleted_by` — uchalasi birga). Faol yozuvlarda nom (katta-kichik harfsiz) va toifa takrorlanmaydi — qisman
 *   UNIQUE indekslar (poygada ham). Mazmuni yuristdan (EQ-10) — jadval bo‘sh yaratiladi.
 * - `moderation_check_item` — tekshiruv bandi: `scope` ALL (har mahsulot) yoki BAD (faqat BAD mahsulot). Faqat TZ 8
 *   talab qilgan tizim bandi qo‘yiladi: BAD mahsulotda «Dori vositasi emas» yozuvi (`NOT_MEDICINE`); qolgan bandlar
 *   (EQ-10 matnidan) admin API orqali kiritiladi.
 * - `product_moderation_check` — tasdiqda belgilangan bandlar (o‘sha paytdagi matni bilan), faqat qo‘shiladi.
 */
export class ModerationRules1800000006400 implements MigrationInterface {
  name = 'ModerationRules1800000006400';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "catalog"."banned_item" (
        "id" BIGSERIAL PRIMARY KEY,
        "name" VARCHAR(255) NOT NULL,
        "reason" TEXT NOT NULL,
        "source_document" VARCHAR(500) NOT NULL,
        "category_id" BIGINT REFERENCES "catalog"."category"("id") ON DELETE SET NULL,
        "created_by" BIGINT,
        "updated_by" BIGINT,
        "deleted_at" TIMESTAMPTZ,
        "deleted_by" BIGINT,
        "is_deleted" BOOLEAN NOT NULL DEFAULT false,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "chk_catalog_banned_item_text" CHECK (
          btrim("name") <> '' AND btrim("reason") <> '' AND btrim("source_document") <> ''
        ),
        CONSTRAINT "chk_catalog_banned_item_deleted"
          CHECK ("is_deleted" = ("deleted_at" IS NOT NULL))
      )
    `);
    await q.query(
      `CREATE UNIQUE INDEX "uq_catalog_banned_item_name" ON "catalog"."banned_item" (lower("name")) WHERE NOT "is_deleted"`,
    );
    await q.query(
      `CREATE UNIQUE INDEX "uq_catalog_banned_item_category" ON "catalog"."banned_item" ("category_id")
         WHERE NOT "is_deleted" AND "category_id" IS NOT NULL`,
    );

    await q.query(`
      CREATE TABLE "catalog"."moderation_check_item" (
        "id" BIGSERIAL PRIMARY KEY,
        "code" VARCHAR(40),
        "title" VARCHAR(255) NOT NULL,
        "description" TEXT,
        "scope" VARCHAR(10) NOT NULL,
        "sort_order" INTEGER NOT NULL DEFAULT 0,
        "created_by" BIGINT,
        "updated_by" BIGINT,
        "deleted_at" TIMESTAMPTZ,
        "deleted_by" BIGINT,
        "is_deleted" BOOLEAN NOT NULL DEFAULT false,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "chk_catalog_check_item_scope" CHECK ("scope" IN ('ALL','BAD')),
        CONSTRAINT "chk_catalog_check_item_title" CHECK (btrim("title") <> ''),
        CONSTRAINT "chk_catalog_check_item_deleted"
          CHECK ("is_deleted" = ("deleted_at" IS NOT NULL)),
        CONSTRAINT "chk_catalog_check_item_system"
          CHECK ("code" IS NULL OR NOT "is_deleted")
      )
    `);
    await q.query(
      `CREATE UNIQUE INDEX "uq_catalog_check_item_code" ON "catalog"."moderation_check_item" ("code") WHERE "code" IS NOT NULL`,
    );
    await q.query(`
      INSERT INTO "catalog"."moderation_check_item" ("code", "title", "description", "scope", "sort_order")
      VALUES ('NOT_MEDICINE', '«Dori vositasi emas» yozuvi bor',
              'BAD mahsulot sahifasi va reklamasida «Dori vositasi emas» yozuvi bo‘lishi shart', 'BAD', 0)
    `);

    await q.query(`
      CREATE TABLE "catalog"."product_moderation_check" (
        "id" BIGSERIAL PRIMARY KEY,
        "product_id" BIGINT NOT NULL REFERENCES "catalog"."product"("id") ON DELETE CASCADE,
        "actor_id" BIGINT,
        "is_bad" BOOLEAN NOT NULL,
        "items" JSONB NOT NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
    await q.query(
      `CREATE INDEX "idx_catalog_product_moderation_check_product" ON "catalog"."product_moderation_check" ("product_id")`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE "catalog"."product_moderation_check"`);
    await q.query(`DROP TABLE "catalog"."moderation_check_item"`);
    await q.query(`DROP TABLE "catalog"."banned_item"`);
  }
}
