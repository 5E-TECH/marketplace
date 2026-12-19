import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-99 (OPT-5): optovik tahlili — mahsulot bo‘yicha operator rad etgan lidlar (davrda kelgan, sabab bo‘yicha). Lid
 * jadvali katta — faqat rad etilgan asosiy lidlarga qisman indeks (BE-64 `idx_lead_lead_rejected_phone` kabi).
 */
export class RejectedProductIndex1800000009900 implements MigrationInterface {
  name = 'RejectedProductIndex1800000009900';

  async up(q: QueryRunner): Promise<void> {
    await q.query(
      `CREATE INDEX IF NOT EXISTS "idx_lead_lead_rejected_product" ON "lead"."lead" ("product_id", "created_at")
         WHERE "status" = 'REJECTED' AND "merged_into_id" IS NULL AND NOT "is_deleted"`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(
      `DROP INDEX IF EXISTS "lead"."idx_lead_lead_rejected_product"`,
    );
  }
}
