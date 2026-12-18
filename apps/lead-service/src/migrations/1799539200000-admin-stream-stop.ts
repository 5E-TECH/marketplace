import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-55: admin sotuvchi sahifasini sabab bilan to‘xtatadi / qayta ochadi.
 * - stream.admin_stopped_*: kim, qachon, nima uchun to‘xtatgan. Belgi bor sahifa sotuvchi blokdan chiqarilganda
 *   qayta ochilmaydi (faqat admin «qayta ochish» bilan).
 * - fraud_action (affiliate_id, created_at): sotuvchi jazolari (ogohlantirish, haq ushlash, blok) bir sotuvchi
 *   bo‘yicha tez o‘qiladi.
 */
export class AdminStreamStop1799539200000 implements MigrationInterface {
  name = 'AdminStreamStop1799539200000';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      ALTER TABLE "lead"."stream"
        ADD COLUMN "admin_stopped_at" TIMESTAMPTZ,
        ADD COLUMN "admin_stopped_by" BIGINT,
        ADD COLUMN "admin_stop_reason" TEXT
    `);
    await q.query(`
      CREATE INDEX "idx_lead_fraud_action_affiliate" ON "lead"."fraud_action" ("affiliate_id", "created_at")
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(
      `DROP INDEX IF EXISTS "lead"."idx_lead_fraud_action_affiliate"`,
    );
    await q.query(`
      ALTER TABLE "lead"."stream"
        DROP COLUMN IF EXISTS "admin_stop_reason",
        DROP COLUMN IF EXISTS "admin_stopped_by",
        DROP COLUMN IF EXISTS "admin_stopped_at"
    `);
  }
}
