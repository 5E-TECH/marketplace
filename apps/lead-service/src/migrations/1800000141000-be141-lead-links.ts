import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-141 (9-qoida, ega qarori 2026-12-23): har sotuvchining arizasi o‘z lidi. Faqat qo‘shadi — mavjud lidlar, shu
 * jumladan eski `MERGED` qatorlar o‘zgarmaydi (guruhsiz, `closed_as_repeat = false`).
 * - `link_group_id` — bir raqam va mahsulotga turli sotuvchilardan kelgan bog‘langan lidlar guruhi;
 * - `closed_as_repeat` — «Takror»: mijoz boshqa sotuvchining arizasini tanlagan. CHECK: faqat asosiy lidi bor `MERGED` da.
 */
export class Be141LeadLinks1800000141000 implements MigrationInterface {
  name = 'Be141LeadLinks1800000141000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE "lead"."lead"
        ADD COLUMN "link_group_id" BIGINT,
        ADD COLUMN "closed_as_repeat" BOOLEAN NOT NULL DEFAULT FALSE,
        ADD CONSTRAINT "chk_lead_lead_closed_as_repeat" CHECK (
          NOT "closed_as_repeat" OR ("status" = 'MERGED' AND "merged_into_id" IS NOT NULL)
        )
    `);
    await q.query(`
      CREATE INDEX "idx_lead_lead_link_group" ON "lead"."lead" ("link_group_id")
        WHERE "link_group_id" IS NOT NULL
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX "lead"."idx_lead_lead_link_group"`);
    await q.query(`
      ALTER TABLE "lead"."lead"
        DROP CONSTRAINT "chk_lead_lead_closed_as_repeat",
        DROP COLUMN "closed_as_repeat",
        DROP COLUMN "link_group_id"
    `);
  }
}
