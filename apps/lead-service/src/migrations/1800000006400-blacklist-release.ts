import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-64: qora ro‘yxatdan qo‘lda chiqarish. Qoida o‘zgarmaydi (BE-12, BE-35; TZ 7): raqamning rad etilgan asosiy
 * lidlari ≥ 2 — qora ro‘yxat. Chiqarishda o‘sha paytdagi rad etilgan lidlar (`lead_ids`) hisobdan chiqadi; yangi rad
 * etishlar yana sanaladi. Jadval faqat qo‘shiladi; kim va nima uchun — `actor_id`, `reason` (gateway auditida ham).
 */
export class BlacklistRelease1800000006400 implements MigrationInterface {
  name = 'BlacklistRelease1800000006400';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "lead"."blacklist_release" (
        "id" BIGSERIAL PRIMARY KEY,
        "phone_e164" VARCHAR(16) NOT NULL,
        "lead_id" BIGINT NOT NULL,
        "lead_ids" BIGINT[] NOT NULL,
        "rejections" INT NOT NULL,
        "reason" TEXT NOT NULL,
        "actor_id" BIGINT NOT NULL,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT "chk_lead_blacklist_release_leads"
          CHECK (cardinality("lead_ids") > 0 AND "rejections" = cardinality("lead_ids")),
        CONSTRAINT "chk_lead_blacklist_release_reason" CHECK (btrim("reason") <> '')
      )
    `);
    await q.query(
      `CREATE INDEX "idx_lead_blacklist_release_phone" ON "lead"."blacklist_release" ("phone_e164", "created_at")`,
    );
    // Ro‘yxat va hisob: raqamning rad etilgan asosiy lidlari (lid jadvali katta — qisman indeks)
    await q.query(
      `CREATE INDEX "idx_lead_lead_rejected_phone" ON "lead"."lead" ("phone_e164")
         WHERE "status" = 'REJECTED' AND "merged_into_id" IS NULL AND NOT "is_deleted"`,
    );
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS "lead"."idx_lead_lead_rejected_phone"`);
    await q.query(`DROP TABLE "lead"."blacklist_release"`);
  }
}
