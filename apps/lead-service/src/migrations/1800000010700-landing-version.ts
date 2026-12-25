import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * BE-116 (TZ LID-7): landing konstruktori versiyalari. Sahifada (oqimda) versiyalar 1, 2, … tartibida; bir vaqtda bitta
 * ishlanayotgan versiya (qoralama yoki moderatsiyada — qisman UNIQUE). Ochiq sahifa — eng oxirgi tasdiqlangan versiya.
 */
export class LandingVersion1800000010700 implements MigrationInterface {
  name = 'LandingVersion1800000010700';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE TABLE "lead"."landing_version" (
        "id" BIGSERIAL PRIMARY KEY,
        "stream_id" BIGINT NOT NULL REFERENCES "lead"."stream"("id"),
        "version" INT NOT NULL,
        "status" VARCHAR(10) NOT NULL DEFAULT 'DRAFT',
        "blocks" JSONB NOT NULL,
        "reject_reason" TEXT,
        "created_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "updated_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
        "submitted_at" TIMESTAMPTZ,
        "reviewed_at" TIMESTAMPTZ,
        "reviewed_by" BIGINT,
        CONSTRAINT "uq_lead_landing_version" UNIQUE ("stream_id", "version"),
        CONSTRAINT "chk_lead_landing_version_status"
          CHECK ("status" IN ('DRAFT', 'PENDING', 'APPROVED', 'REJECTED'))
      )
    `);
    await q.query(`
      CREATE UNIQUE INDEX "uq_lead_landing_version_working"
        ON "lead"."landing_version" ("stream_id") WHERE "status" IN ('DRAFT', 'PENDING')
    `);
    await q.query(`
      CREATE INDEX "idx_lead_landing_version_status"
        ON "lead"."landing_version" ("status", "submitted_at")
    `);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query('DROP TABLE IF EXISTS "lead"."landing_version"');
  }
}
