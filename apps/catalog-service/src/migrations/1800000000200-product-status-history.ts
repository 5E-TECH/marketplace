import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-25 (FE-23 §4, FE-12 §1, FE-25 §9): mahsulot holati tarixi va kim kiritgani.
 * - `submitted_at` — moderatsiyaga yuborilgan vaqt (`PENDING_REVIEW` ga kirganda; hozir — yaratilganda);
 * - `status_changed_at`, `status_changed_by` — holat yoki to‘xtatish (`is_blocked`) oxirgi o‘zgargan vaqt va kim
 *   (foydalanuvchi ID; tizim yoki yaratish — null). Oddiy tahrir yozmaydi;
 * - `created_by`, `created_by_role` — kiritgan foydalanuvchi va uning roli (optovikning o‘zi yoki xodim).
 *
 * Mavjud yozuvlarda [taklif]: holat vaqti — `updated_at` (aniq vaqt audit jurnalida — identity, boshqa sxemada),
 * yuborilgan vaqt — `created_at` (qoralamadan tashqari: BE-07 dan beri mahsulot yaratilishi bilan moderatsiyaga
 * tushadi); kim kiritgani noma’lum — null. Optovik kabinetining ro‘yxati `shop_id` bo‘yicha (filtr va yorliq sonlari) —
 * indeks.
 */
export class ProductStatusHistory1800000000200 implements MigrationInterface {
  name = 'ProductStatusHistory1800000000200';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE "catalog"."product"
        ADD COLUMN "submitted_at" TIMESTAMPTZ,
        ADD COLUMN "status_changed_at" TIMESTAMPTZ,
        ADD COLUMN "status_changed_by" BIGINT,
        ADD COLUMN "created_by" BIGINT,
        ADD COLUMN "created_by_role" VARCHAR(20)
    `);
    await q.query(`
      UPDATE "catalog"."product"
         SET "status_changed_at" = "updated_at",
             "submitted_at" = CASE WHEN "status" <> 'DRAFT' THEN "created_at" END
    `);
    await q.query(
      `CREATE INDEX "idx_catalog_product_shop_id" ON "catalog"."product" ("shop_id")`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX "catalog"."idx_catalog_product_shop_id"`);
    await q.query(`
      ALTER TABLE "catalog"."product"
        DROP COLUMN "created_by_role",
        DROP COLUMN "created_by",
        DROP COLUMN "status_changed_by",
        DROP COLUMN "status_changed_at",
        DROP COLUMN "submitted_at"
    `);
  }
}
