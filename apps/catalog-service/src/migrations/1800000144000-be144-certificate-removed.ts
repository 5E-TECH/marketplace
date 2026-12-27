import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-144: mahsulot sertifikatini olib tashlash va almashtirish — yozuv o‘chirilmaydi (o‘zgartirish so‘rovlari unga
 * havola qiladi, tarix qoladi), `removed_at` belgilanadi. Optovik kabineti ro‘yxati va joriy sertifikat — faqat
 * olib tashlanmaganlar.
 */
export class Be144CertificateRemoved1800000144000 implements MigrationInterface {
  name = 'Be144CertificateRemoved1800000144000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE "catalog"."wholesaler_document"
      ADD COLUMN "removed_at" TIMESTAMPTZ,
      ADD COLUMN "removed_by" BIGINT`);
    await q.query(
      `CREATE INDEX "idx_catalog_wholesaler_document_certificate" ON "catalog"."wholesaler_document" ("product_id", "id" DESC)
        WHERE "kind" = 'CERTIFICATE' AND "removed_at" IS NULL`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(
      `DROP INDEX IF EXISTS "catalog"."idx_catalog_wholesaler_document_certificate"`,
    );
    await q.query(`ALTER TABLE "catalog"."wholesaler_document"
      DROP COLUMN "removed_by",
      DROP COLUMN "removed_at"`);
  }
}
