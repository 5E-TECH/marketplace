import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-25 (FE-23 §1–2, FE-25 §2, §8): optovik profili — rahbar F.I.Sh., holat tarixi (qachon, kim, to‘xtatish sababi),
 * admin so‘ragan qo‘shimcha hujjat; yopiq hujjatni admin birinchi ochgan vaqt. Hammasi `select: false` (rekvizitlar
 * kabi — ochiq javoblarga chiqmaydi).
 *
 * Mavjud yozuvlarda holat vaqti — `updated_at` [taklif]: aniq vaqt audit jurnalida (identity), boshqa sxemada. Keyin
 * yaratilgan yozuvda — yaratilgan vaqt (sukut `now()`).
 */
export class WholesalerProfileFields1800000000100 implements MigrationInterface {
  name = 'WholesalerProfileFields1800000000100';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE "catalog"."shop"
        ADD COLUMN "director_name" VARCHAR(255),
        ADD COLUMN "status_changed_at" TIMESTAMPTZ,
        ADD COLUMN "status_changed_by" BIGINT,
        ADD COLUMN "suspend_reason" VARCHAR(500),
        ADD COLUMN "document_request_note" VARCHAR(1000),
        ADD COLUMN "document_request_at" TIMESTAMPTZ,
        ADD COLUMN "document_request_by" BIGINT,
        ADD CONSTRAINT "chk_catalog_shop_document_request"
          CHECK (("document_request_note" IS NULL) = ("document_request_at" IS NULL))
    `);
    await q.query(
      `UPDATE "catalog"."shop" SET "status_changed_at" = "updated_at"`,
    );
    await q.query(
      `ALTER TABLE "catalog"."shop" ALTER COLUMN "status_changed_at" SET DEFAULT now()`,
    );
    await q.query(`
      ALTER TABLE "catalog"."wholesaler_document"
        ADD COLUMN "reviewed_at" TIMESTAMPTZ,
        ADD COLUMN "reviewed_by" BIGINT
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE "catalog"."wholesaler_document"
        DROP COLUMN "reviewed_by",
        DROP COLUMN "reviewed_at"
    `);
    await q.query(`
      ALTER TABLE "catalog"."shop"
        DROP CONSTRAINT "chk_catalog_shop_document_request",
        DROP COLUMN "document_request_by",
        DROP COLUMN "document_request_at",
        DROP COLUMN "document_request_note",
        DROP COLUMN "suspend_reason",
        DROP COLUMN "status_changed_by",
        DROP COLUMN "status_changed_at",
        DROP COLUMN "director_name"
    `);
  }
}
