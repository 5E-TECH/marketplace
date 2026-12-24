import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-137 (SF-19): saytdagi ochiq formadan kelgan shikoyat BE-67 ro‘yxatiga tushadi.
 * - Formada yozuvchi xodim yo‘q (`created_by` NULL), sotuvchi ham bo‘lmasligi mumkin (asosiy sayt buyurtmasi).
 * - Lid topilmasa shikoyat lidsiz qoladi: aloqa ma’lumoti faqat shunda saqlanadi (`contact_*`); lid bo‘lsa — lidniki.
 * - `verified` — kim yozgani aniq: xodim yoki havola tokeni egasi. Tokensiz forma — FALSE.
 * Xodim yozgan shikoyat qoidasi (lid, sotuvchi va mahsulot majburiy) CHECK da avvalgidek qoladi.
 */
export class Be137SiteComplaint1800000137000 implements MigrationInterface {
  name = 'Be137SiteComplaint1800000137000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE "lead"."complaint"
        ALTER COLUMN "lead_id" DROP NOT NULL,
        ALTER COLUMN "affiliate_id" DROP NOT NULL,
        ALTER COLUMN "product_id" DROP NOT NULL,
        ALTER COLUMN "created_by" DROP NOT NULL,
        ADD COLUMN "verified" BOOLEAN NOT NULL DEFAULT TRUE,
        ADD COLUMN "contact_name" VARCHAR(100),
        ADD COLUMN "contact_phone" VARCHAR(16),
        ADD COLUMN "claimed_order" VARCHAR(20)
    `);
    await q.query(`
      ALTER TABLE "lead"."complaint"
        ADD CONSTRAINT "chk_lead_complaint_author" CHECK (
          CASE WHEN "created_by" IS NULL
            THEN "source" = 'SITE_FORM'
            ELSE "verified" AND "lead_id" IS NOT NULL AND "affiliate_id" IS NOT NULL
          END
        ),
        ADD CONSTRAINT "chk_lead_complaint_lead" CHECK (
          CASE WHEN "lead_id" IS NULL
            THEN NOT "verified" AND "contact_phone" IS NOT NULL
                 AND num_nonnulls("order_id", "affiliate_id", "stream_id", "product_id", "creative_id") = 0
            ELSE "product_id" IS NOT NULL AND num_nonnulls("contact_name", "contact_phone") = 0
          END
        )
    `);
    // takror yuborilgan shikoyatni topish (lidli shikoyatda idx_lead_complaint_lead ishlaydi)
    await q.query(`
      CREATE INDEX "idx_lead_complaint_contact_phone" ON "lead"."complaint" ("contact_phone")
        WHERE "contact_phone" IS NOT NULL
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    // Eski sxemada yozuvchi, lid va sotuvchi majburiy — formadan kelgan shikoyat unga sig‘maydi
    const [{ count }] = (await q.query(
      `SELECT count(*)::int AS count FROM "lead"."complaint" WHERE "created_by" IS NULL`,
    )) as Array<{ count: number }>;
    if (count > 0)
      throw new Error(
        `${this.name}: saytdan kelgan ${count} ta shikoyat bor — migratsiya qaytarilmaydi`,
      );
    await q.query(`DROP INDEX "lead"."idx_lead_complaint_contact_phone"`);
    await q.query(`
      ALTER TABLE "lead"."complaint"
        DROP CONSTRAINT "chk_lead_complaint_lead",
        DROP CONSTRAINT "chk_lead_complaint_author",
        DROP COLUMN "claimed_order",
        DROP COLUMN "contact_phone",
        DROP COLUMN "contact_name",
        DROP COLUMN "verified",
        ALTER COLUMN "created_by" SET NOT NULL,
        ALTER COLUMN "product_id" SET NOT NULL,
        ALTER COLUMN "affiliate_id" SET NOT NULL,
        ALTER COLUMN "lead_id" SET NOT NULL
    `);
  }
}
